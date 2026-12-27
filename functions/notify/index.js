const functions = require('@google-cloud/functions-framework');

const baht = (n) => Number(n || 0).toLocaleString('th-TH');

const TEMPLATES = {
  'order.created': (e) => ({
    severity: 'NOTICE',
    alertText: `มีออเดอร์ใหม่ ${String(e.orderId).slice(0, 8)} จำนวน ${e.itemCount} รายการ รวม ${baht(e.total)} บาท`,
  }),
  'stock.low': (e) => ({
    severity: 'WARNING',
    alertText: `ยาใกล้หมด: ${e.name} เหลือ ${e.remaining} ชิ้น`,
  }),
  'temp.high': (e) => ({
    severity: 'ERROR',
    alertText: `ตู้ยาร้อนเกิน: ${e.cabinet} วัดได้ ${e.celsius} องศา (ต้องไม่เกิน 8)`,
  }),
};

// Pub/Sub -> ฟังก์ชันนี้ -> Cloud Logging -> log-based alert ส่งอีเมลถึงเภสัชกร
functions.cloudEvent('notify', (cloudEvent) => {
  const raw = cloudEvent.data?.message?.data;
  let event;
  try {
    event = JSON.parse(Buffer.from(raw ?? '', 'base64').toString('utf8'));
  } catch {
    // ข้อความเสีย: จด log แล้วจบ ไม่ throw เพราะส่งซ้ำก็ยังเสียเหมือนเดิม
    console.log(JSON.stringify({ severity: 'ERROR', message: 'bad message', id: cloudEvent.id }));
    return;
  }
  const template = TEMPLATES[event.type];
  if (!template) {
    console.log(JSON.stringify({ severity: 'INFO', message: `ignored ${event.type}` }));
    return;
  }
  const { severity, alertText } = template(event);
  console.log(JSON.stringify({ severity, message: alertText, alertText, eventType: event.type }));
});
