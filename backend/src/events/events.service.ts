import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';

const TIMEOUT_MS = 5000;

/**
 * ส่งเหตุการณ์ของร้านเข้า Pub/Sub ผ่าน REST API ถ้าไม่ได้ตั้ง PUBSUB_TOPIC จะไม่ทำอะไร
 * ใช้สิทธิ์ของ service account ที่ผูกกับ VM (ขอ token จาก metadata server) จึงไม่ต้องมีไฟล์ key
 */
@Injectable()
export class EventsService {
  private readonly logger = new Logger(EventsService.name);
  private readonly topic?: string;
  private readonly apiUrl: string;
  private readonly metadataUrl: string;
  private projectId?: string;
  private token?: { value: string; expiresAt: number };

  constructor(config: ConfigService) {
    this.topic = config.get<string>('PUBSUB_TOPIC') || undefined;
    this.projectId = config.get<string>('GOOGLE_CLOUD_PROJECT') || undefined;
    this.apiUrl = config.get<string>('PUBSUB_API_URL') || 'https://pubsub.googleapis.com';
    const host = config.get<string>('GCE_METADATA_HOST') || 'metadata.google.internal';
    this.metadataUrl = `http://${host}/computeMetadata/v1`;
  }

  /** ไม่ต้อง await: Pub/Sub ล่มต้องไม่ทำให้การสั่งซื้อล้มเหลว */
  publish(type: string, data: Record<string, unknown>): void {
    if (!this.topic) return;
    this.send(type, data)
      .then(() => this.logger.log(`published ${type}`))
      .catch((err) => this.logger.error(`publish ${type} failed: ${err?.message ?? err}`));
  }

  private async send(type: string, data: Record<string, unknown>): Promise<void> {
    const body = JSON.stringify({ type, at: new Date().toISOString(), ...data });
    const token = await this.getToken();
    this.projectId ??= await (await this.metadata('/project/project-id')).text();

    const res = await fetch(
      `${this.apiUrl}/v1/projects/${this.projectId}/topics/${this.topic}:publish`,
      {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          messages: [{ data: Buffer.from(body).toString('base64'), attributes: { type } }],
        }),
        signal: AbortSignal.timeout(TIMEOUT_MS),
      },
    );
    if (!res.ok) throw new Error(`HTTP ${res.status} ${(await res.text()).slice(0, 200)}`);
  }

  private async getToken(): Promise<string> {
    if (this.token && Date.now() < this.token.expiresAt) return this.token.value;
    const res = await this.metadata('/instance/service-accounts/default/token');
    const json = (await res.json()) as { access_token: string; expires_in: number };
    this.token = {
      value: json.access_token,
      expiresAt: Date.now() + (json.expires_in - 60) * 1000,
    };
    return this.token.value;
  }

  private async metadata(path: string): Promise<Response> {
    const res = await fetch(this.metadataUrl + path, {
      headers: { 'Metadata-Flavor': 'Google' },
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    if (!res.ok) throw new Error(`metadata HTTP ${res.status}`);
    return res;
  }
}
