import { MongooseModule, getModelToken } from '@nestjs/mongoose';
import { Test } from '@nestjs/testing';
import { MongoMemoryServer } from 'mongodb-memory-server';
import type { Model } from 'mongoose';
import { InboundMessage, InboundMessageSchema } from './inbound-message.schema.js';
import { InboxService } from './inbox.service.js';
import type { WebhookPayload } from './webhook.schema.js';

const PHONE_ID = '1234567890';
const payload = (id: string, phoneId = PHONE_ID): WebhookPayload => ({
  object: 'whatsapp_business_account',
  entry: [
    {
      id: 'waba',
      changes: [
        {
          field: 'messages',
          value: {
            metadata: { phone_number_id: phoneId },
            contacts: [{ wa_id: '2348012345678', profile: { name: 'Ada' } }],
            messages: [{ id, from: '2348012345678', type: 'text', text: { body: 'wig 7k' } }],
          },
        },
      ],
    },
  ],
});

describe('InboxService (real MongoDB)', () => {
  let mongod: MongoMemoryServer;
  let service: InboxService;
  let model: Model<InboundMessage>;
  let close: () => Promise<void>;

  beforeAll(async () => {
    mongod = await MongoMemoryServer.create();
    const mod = await Test.createTestingModule({
      imports: [
        MongooseModule.forRoot(mongod.getUri('test')),
        MongooseModule.forFeature([{ name: InboundMessage.name, schema: InboundMessageSchema }]),
      ],
      providers: [InboxService],
    }).compile();
    service = mod.get(InboxService);
    model = mod.get(getModelToken(InboundMessage.name));
    await model.init();
    close = async () => {
      await mod.close();
      await mongod.stop();
    };
  }, 120_000);

  afterAll(() => close());
  beforeEach(() => model.deleteMany({}));

  it('stores a new message with status received', async () => {
    expect(await service.ingest(payload('wamid.a'), PHONE_ID)).toBe(1);
    const doc = await model.findOne({ wamid: 'wamid.a' }).lean();
    expect(doc).toMatchObject({ waId: '2348012345678', profileName: 'Ada', body: 'wig 7k', status: 'received' });
  });

  it('is idempotent: the same wamid delivered twice stores once', async () => {
    expect(await service.ingest(payload('wamid.b'), PHONE_ID)).toBe(1);
    expect(await service.ingest(payload('wamid.b'), PHONE_ID)).toBe(0);
    expect(await model.countDocuments({ wamid: 'wamid.b' })).toBe(1);
  });

  it('survives concurrent duplicate deliveries', async () => {
    const results = await Promise.all(
      Array.from({ length: 5 }, () => service.ingest(payload('wamid.c'), PHONE_ID)),
    );
    expect(results.reduce((a, b) => a + b, 0)).toBe(1);
    expect(await model.countDocuments({ wamid: 'wamid.c' })).toBe(1);
  });

  it('ignores events for another phone number id', async () => {
    expect(await service.ingest(payload('wamid.d', '999'), PHONE_ID)).toBe(0);
    expect(await model.countDocuments()).toBe(0);
  });
});
