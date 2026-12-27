import {
  BadRequestException,
  Injectable,
  NotFoundException,
  ForbiddenException,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository, DataSource } from 'typeorm';
import {
  CustomerDecisionStatus,
  Order,
  OrderStatus,
  PaymentStatus,
} from './entities/order.entity';
import { OrderItem } from './entities/order-item.entity';
import { Product } from '../products/entities/products.entity';
import { Cart } from '../cart/entities/cart.entity';
import { CartItem } from '../cart/entities/cart-item.entity';
import { CreateOrderDto } from './dto/create-order.dto';
import { AddItemsToOrderDto } from './dto/add-items-to-order.dto';
import { UpdateOrderStatusDto } from './dto/update-order-status.dto';
import {
  OutOfStockDecision,
  RespondOutOfStockDecisionDto,
} from './dto/respond-out-of-stock-decision.dto';
import { EventsService } from '../events/events.service';
import { RequestOutOfStockDecisionDto } from './dto/request-out-of-stock-decision.dto';

const LOW_STOCK_THRESHOLD = 10;

/** เรียงตาม id เพื่อให้ทุก transaction ล็อกแถวตามลำดับเดียวกัน จะได้ไม่เกิด deadlock */
const byId = <T>(items: T[], id: (item: T) => string | undefined): T[] =>
  [...items].sort((a, b) => ((id(a) ?? '') < (id(b) ?? '') ? -1 : 1));

@Injectable()
export class OrdersService {
  constructor(
    @InjectRepository(Order)
    private readonly orderRepository: Repository<Order>,
    @InjectRepository(Product)
    private readonly productRepository: Repository<Product>,
    private readonly dataSource: DataSource,
    private readonly events: EventsService,
  ) {}

  /** SELECT ... FOR UPDATE: คนที่สั่งสินค้าชิ้นเดียวกันพร้อมกันต้องรอคิวจนกว่าอีกคนจะเสร็จ */
  private lockProduct(
    queryRunner: ReturnType<DataSource['createQueryRunner']>,
    id: string,
  ): Promise<Product | null> {
    return queryRunner.manager.findOne(Product, {
      where: { id },
      lock: { mode: 'pessimistic_write' },
    });
  }

  private publishLowStock(products: Product[], stockBefore: Map<string, number>): void {
    const latest = new Map(products.map((p) => [p.id, p]));
    for (const product of latest.values()) {
      const before = stockBefore.get(product.id) ?? 0;
      if (before >= LOW_STOCK_THRESHOLD && product.stockQuantity < LOW_STOCK_THRESHOLD) {
        this.events.publish('stock.low', {
          productId: product.id,
          name: product.name,
          remaining: product.stockQuantity,
        });
      }
    }
  }

  private isMedicineOrMedicalDeviceProduct(product: Product | undefined): boolean {
    if (!product) return false;
    return product.isControlled;
  }

  private requiresPharmacistFlow(products: Product[]): boolean {
    return products.some((product) => this.isMedicineOrMedicalDeviceProduct(product));
  }

  private isPrescriptionOnlyOrder(createOrderDto: CreateOrderDto): boolean {
    return (
      !!createOrderDto.prescriptionImage &&
      (!createOrderDto.items || createOrderDto.items.length === 0)
    );
  }

  private async restoreStockForOrderItems(
    queryRunner: ReturnType<DataSource['createQueryRunner']>,
    items: OrderItem[],
  ): Promise<void> {
    for (const item of byId(items, (i) => i.product?.id ?? i.productId)) {
      const productId = item.product?.id ?? item.productId;
      if (!productId) continue;

      const product = await this.lockProduct(queryRunner, productId);

      if (product) {
        product.stockQuantity += item.quantity;
        product.inStock = true;
        await queryRunner.manager.save(product);
      }
    }
  }

  async create(userId: string, createOrderDto: CreateOrderDto): Promise<Order> {
    const queryRunner = this.dataSource.createQueryRunner();

    await queryRunner.connect();
    await queryRunner.startTransaction();

    try {
      let totalAmount = 0;
      const orderItemsToSave: OrderItem[] = [];
      const orderedProducts: Product[] = [];
      const stockBefore = new Map<string, number>();

      const cart = await queryRunner.manager.findOne(Cart, {
        where: { user: { id: userId } },
      });

      for (const itemDto of byId(createOrderDto.items ?? [], (i) => i.productId)) {
        const product = await this.lockProduct(queryRunner, itemDto.productId);

        if (cart) {
          await queryRunner.manager.delete(CartItem, {
            cart: { id: cart.id },
            product: { id: itemDto.productId },
          });
        }

        if (!product) {
          throw new NotFoundException(`Product ${itemDto.productId} not found`);
        }

        if (product.stockQuantity < itemDto.quantity) {
          throw new BadRequestException(
            `Not enough stock for ${product.name}. Available: ${product.stockQuantity}`,
          );
        }

        if (!stockBefore.has(product.id)) stockBefore.set(product.id, product.stockQuantity);
        product.stockQuantity -= itemDto.quantity;
        if (product.stockQuantity === 0) {
          product.inStock = false;
        }

        await queryRunner.manager.save(product);
        orderedProducts.push(product);

        const orderItem = new OrderItem();
        orderItem.product = product;
        orderItem.quantity = itemDto.quantity;
        orderItem.priceAtTime = product.price;

        totalAmount += product.price * itemDto.quantity;
        orderItemsToSave.push(orderItem);
      }

      const order = new Order();
      order.user = { id: userId } as any;
      order.totalAmount = totalAmount;
      order.prescriptionImage = createOrderDto.prescriptionImage;
      order.shippingAddress = createOrderDto.shippingAddress;
      order.notes = createOrderDto.notes;
      order.items = orderItemsToSave;

      if (this.isPrescriptionOnlyOrder(createOrderDto)) {
        order.status = OrderStatus.PRESCRIPTION;
      } else if (
        this.requiresPharmacistFlow(orderedProducts) &&
        createOrderDto.prescriptionImage
      ) {
        order.status = OrderStatus.PRESCRIPTION;
      } else {
        order.status = OrderStatus.PENDING_REVIEW;
      }

      const savedOrder = await queryRunner.manager.save(Order, order);

      await queryRunner.commitTransaction();

      this.events.publish('order.created', {
        orderId: savedOrder.id,
        status: savedOrder.status,
        total: Number(savedOrder.totalAmount),
        itemCount: orderItemsToSave.length,
      });
      this.publishLowStock(orderedProducts, stockBefore);
      return this.findOne(savedOrder.id);
    } catch (err) {
      await queryRunner.rollbackTransaction();
      throw err;
    } finally {
      await queryRunner.release();
    }
  }

  async findAll(): Promise<Order[]> {
    return this.orderRepository.find({
      relations: ['user', 'items', 'items.product'],
      order: { createdAt: 'DESC' },
    });
  }

  async findByUser(userId: string): Promise<Order[]> {
    return this.orderRepository.find({
      where: { user: { id: userId } },
      relations: ['items', 'items.product'],
      order: { createdAt: 'DESC' },
    });
  }

  async findOne(id: string): Promise<Order> {
    const order = await this.orderRepository.findOne({
      where: { id },
      relations: ['user', 'items', 'items.product'],
    });

    if (!order) {
      throw new NotFoundException(`Order with ID ${id} not found`);
    }

    return order;
  }

  async updateStatus(
    id: string,
    updateOrderStatusDto: UpdateOrderStatusDto,
  ): Promise<Order> {
    const order = await this.findOne(id);
    const orderNeedsPharmacistFlow = order.items.some((item) =>
      this.isMedicineOrMedicalDeviceProduct(item.product),
    );

    if (
      !orderNeedsPharmacistFlow &&
      !order.prescriptionImage &&
      (updateOrderStatusDto.status === OrderStatus.PRESCRIPTION ||
        updateOrderStatusDto.status === OrderStatus.STOCK)
    ) {
      throw new BadRequestException(
        'Orders that are not medicine/medical-device cannot use PRESCRIPTION or STOCK status',
      );
    }

    if (
      (order.status === OrderStatus.PROCESSING || order.status === OrderStatus.STOCK) &&
      updateOrderStatusDto.status === OrderStatus.DONE
    ) {
      if (order.paymentStatus !== PaymentStatus.APPROVED) {
        throw new BadRequestException(
          'ไม่สามารถดำเนินการต่อได้: แอดมินยังไม่ได้ตรวจสอบและยืนยันบิลชำระเงิน',
        );
      }
    }

    order.status = updateOrderStatusDto.status;

    if (updateOrderStatusDto.status === OrderStatus.CANCELLED) {
      const queryRunner = this.dataSource.createQueryRunner();
      await queryRunner.connect();
      await queryRunner.startTransaction();

      try {
        await this.restoreStockForOrderItems(queryRunner, order.items);
        await queryRunner.manager.save(Order, order);
        await queryRunner.commitTransaction();
      } catch (err) {
        await queryRunner.rollbackTransaction();
        throw err;
      } finally {
        await queryRunner.release();
      }
    } else {
      await this.orderRepository.save(order);
    }

    return this.findOne(id);
  }

  async addItemsToOrder(id: string, dto: AddItemsToOrderDto): Promise<Order> {
    const order = await this.findOne(id);

    if (order.status !== OrderStatus.PRESCRIPTION) {
      throw new BadRequestException(
        'Items can only be added to orders with PRESCRIPTION status',
      );
    }

    if (!dto.items || dto.items.length === 0) {
      throw new BadRequestException('At least one item is required');
    }

    const queryRunner = this.dataSource.createQueryRunner();
    await queryRunner.connect();
    await queryRunner.startTransaction();

    try {
      await this.restoreStockForOrderItems(queryRunner, order.items);

      await queryRunner.manager.delete(OrderItem, { orderId: id });

      let totalAmount = 0;
      const newItems: OrderItem[] = [];
      const stockBefore = new Map<string, number>();

      for (const itemDto of byId(dto.items, (i) => i.productId)) {
        const product = await this.lockProduct(queryRunner, itemDto.productId);

        if (!product) {
          throw new NotFoundException(`Product ${itemDto.productId} not found`);
        }

        if (product.stockQuantity < itemDto.quantity) {
          throw new BadRequestException(
            `Not enough stock for ${product.name}. Available: ${product.stockQuantity}`,
          );
        }

        if (!stockBefore.has(product.id)) stockBefore.set(product.id, product.stockQuantity);
        product.stockQuantity -= itemDto.quantity;
        if (product.stockQuantity === 0) product.inStock = false;
        await queryRunner.manager.save(product);

        const item = new OrderItem();
        item.order = { id } as Order;
        item.product = product;
        item.quantity = itemDto.quantity;
        item.priceAtTime = product.price;

        totalAmount += product.price * itemDto.quantity;
        newItems.push(item);
      }

      for (const item of newItems) {
        await queryRunner.manager
          .createQueryBuilder()
          .insert()
          .into(OrderItem)
          .values({
            orderId: id,
            productId: item.product.id,
            quantity: item.quantity,
            priceAtTime: item.priceAtTime,
          })
          .execute();
      }

      await queryRunner.manager.update(Order, id, {
        totalAmount,
        pharmacistActionRequired: false,
        customerDecisionStatus: null,
        customerRespondedAt: null,
      });

      await queryRunner.commitTransaction();
      this.publishLowStock(newItems.map((i) => i.product), stockBefore);
    } catch (err) {
      await queryRunner.rollbackTransaction();
      throw err;
    } finally {
      await queryRunner.release();
    }

    return this.findOne(id);
  }

  async requestOutOfStockDecision(
    orderId: string,
    dto: RequestOutOfStockDecisionDto,
  ): Promise<Order> {
    const order = await this.findOne(orderId);

    if (order.status !== OrderStatus.PRESCRIPTION) {
      throw new BadRequestException('สามารถส่งข้อความแจ้งยาหมดได้เฉพาะออเดอร์ที่รอตรวจใบสั่งยา');
    }

    order.pharmacistNotes = dto.message.trim();
    order.pharmacistActionRequired = true;
    order.customerDecisionStatus = CustomerDecisionStatus.PENDING;
    order.pharmacistRequestedAt = new Date();
    order.customerRespondedAt = null;

    await this.orderRepository.save(order);
    return this.findOne(orderId);
  }

  async respondOutOfStockDecision(
    orderId: string,
    userId: string,
    dto: RespondOutOfStockDecisionDto,
  ): Promise<Order> {
    const order = await this.findOne(orderId);

    if (order.user?.id !== userId) {
      throw new ForbiddenException('This order does not belong to you');
    }

    if (!order.pharmacistActionRequired || order.customerDecisionStatus !== CustomerDecisionStatus.PENDING) {
      throw new BadRequestException('ไม่มีคำขอตอบกลับจากเภสัชกรสำหรับออเดอร์นี้');
    }

    order.customerRespondedAt = new Date();
    order.pharmacistActionRequired = false;

    if (dto.decision === OutOfStockDecision.ACCEPT) {
      order.customerDecisionStatus = CustomerDecisionStatus.ACCEPTED;
      order.status = OrderStatus.PRESCRIPTION;
    } else {
      order.customerDecisionStatus = CustomerDecisionStatus.DECLINED;
      order.status = OrderStatus.CANCELLED;

      const queryRunner = this.dataSource.createQueryRunner();
      await queryRunner.connect();
      await queryRunner.startTransaction();

      try {
        await this.restoreStockForOrderItems(queryRunner, order.items);
        await queryRunner.manager.save(Order, order);
        await queryRunner.commitTransaction();
      } catch (err) {
        await queryRunner.rollbackTransaction();
        throw err;
      } finally {
        await queryRunner.release();
      }

      return this.findOne(orderId);
    }

    await this.orderRepository.save(order);
    return this.findOne(orderId);
  }

  async submitPayment(
    orderId: string,
    userId: string,
    payload: {
      method: 'BANK_TRANSFER' | 'PROMPTPAY';
      note: string;
      slipUrl: string;
    },
  ): Promise<Order> {
    const order = await this.orderRepository.findOne({
      where: { id: orderId },
      relations: ['user', 'items', 'items.product'],
    });

    if (!order) {
      throw new NotFoundException(`Order with ID ${orderId} not found`);
    }

    if (order.user?.id !== userId) {
      throw new ForbiddenException('This order does not belong to you');
    }

    if (
      order.paymentStatus &&
      order.paymentStatus !== PaymentStatus.UNPAID &&
      order.paymentStatus !== PaymentStatus.REJECTED
    ) {
      throw new BadRequestException('Payment already submitted or approved');
    }

    order.paymentMethod = payload.method;
    order.paymentSlipUrl = payload.slipUrl;
    order.paymentNote = payload.note;
    order.paidAt = new Date();
    order.paymentStatus = PaymentStatus.PENDING_REVIEW;

    await this.orderRepository.save(order);
    return this.findOne(orderId);
  }

  async verifyPayment(
    orderId: string,
    adminId: string,
    payload: {
      status: PaymentStatus;
      note?: string;
    },
  ): Promise<Order> {
    const order = await this.orderRepository.findOne({
      where: { id: orderId },
      relations: ['user', 'items', 'items.product'],
    });

    if (!order) {
      throw new NotFoundException(`Order with ID ${orderId} not found`);
    }

    if (
      payload.status !== PaymentStatus.APPROVED &&
      payload.status !== PaymentStatus.REJECTED
    ) {
      throw new BadRequestException('Invalid payment verification status');
    }

    order.paymentStatus = payload.status;

    if (payload.status === PaymentStatus.REJECTED) {
      order.status = OrderStatus.CANCELLED;
    }

    if (payload.note) {
      order.paymentNote = order.paymentNote
        ? `${order.paymentNote}\nAdmin: ${payload.note}`
        : `Admin: ${payload.note}`;
    }

    await this.orderRepository.save(order);
    return this.findOne(orderId);
  }

  async remove(id: string): Promise<{ message: string }> {
    const order = await this.orderRepository.findOne({
      where: { id },
      relations: ['items', 'items.product'],
    });

    if (!order) {
      throw new NotFoundException(`Order with ID ${id} not found`);
    }

    if (order.status !== OrderStatus.CANCELLED) {
      throw new BadRequestException('Can delete only cancelled orders');
    }

    const queryRunner = this.dataSource.createQueryRunner();
    await queryRunner.connect();
    await queryRunner.startTransaction();

    try {
      await queryRunner.manager.delete(OrderItem, { orderId: id });
      await queryRunner.manager.delete(Order, { id });

      await queryRunner.commitTransaction();
      return { message: 'Deleted successfully' };
    } catch (err) {
      await queryRunner.rollbackTransaction();
      throw err;
    } finally {
      await queryRunner.release();
    }
  }
}