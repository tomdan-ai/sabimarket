import { ConfigModule } from '@nestjs/config';
import { MongooseModule, getModelToken } from '@nestjs/mongoose';
import { Test } from '@nestjs/testing';
import { MongoMemoryServer } from 'mongodb-memory-server';
import type { Model } from 'mongoose';
import { AiService } from '../ai/ai.service.js';
import type { Intent } from '../ai/ai.schemas.js';
import { Contact, ContactSchema, LeadLink, LeadLinkSchema, SearchEvent, SearchEventSchema, Vendor, VendorSchema } from '../database/schemas.js';
import { InboundMessage, InboundMessageSchema } from '../whatsapp/inbound-message.schema.js';
import { WhatsappClient } from '../whatsapp/whatsapp-client.service.js';
import { ConversationService } from './conversation.service.js';
import { InboxWorker, MAX_ATTEMPTS } from './inbox-worker.service.js';
import { VendorsService } from './vendors.service.js';

const intent = (o: Partial<Intent>): Intent => ({
  intent: 'other', itemDescription: null, category: null, area: null, vendorName: null,
  keywords: [], priceMinNaira: null, priceMaxNaira: null, ...o,
});

describe('bot (real MongoDB, fake AI and WhatsApp)', () => {
  let mongod: MongoMemoryServer;
  let close: () => Promise<void>;
  let worker: InboxWorker;
  let inbox: Model<InboundMessage>;
  let vendors: Model<Vendor>;
  let leads: Model<LeadLink>;
  let events: Model<SearchEvent>;
  let contacts: Model<Contact>;
  const classify = vi.fn();
  const sendText = vi.fn();
  let n = 0;

  const put = (waId: string, body: string, extra: Partial<InboundMessage> = {}) =>
    inbox.create({ wamid: `wamid.${++n}`, waId, type: 'text', body, payload: {}, status: 'received', receivedAt: new Date(), ...extra });
  const drain = async () => { while (await worker.tick()) { /* until empty */ } };

  beforeAll(async () => {
    mongod = await MongoMemoryServer.create();
    const mod = await Test.createTestingModule({
      imports: [
        ConfigModule.forRoot({ isGlobal: true, ignoreEnvFile: true, load: [() => ({ PUBLIC_BASE_URL: 'https://x.test', WORKER_ENABLED: false })] }),
        MongooseModule.forRoot(mongod.getUri('test')),
        MongooseModule.forFeature([
          { name: Vendor.name, schema: VendorSchema }, { name: SearchEvent.name, schema: SearchEventSchema },
          { name: Contact.name, schema: ContactSchema }, { name: LeadLink.name, schema: LeadLinkSchema },
          { name: InboundMessage.name, schema: InboundMessageSchema },
        ]),
      ],
      providers: [
        VendorsService, ConversationService, InboxWorker,
        {
          provide: AiService,
          useValue: {
            classify,
            transcribe: vi.fn(),
            describeImage: vi.fn(),
            generateReply: ({ fallback }: { fallback: string }) => Promise.resolve(fallback),
          },
        },
        { provide: WhatsappClient, useValue: { sendText, downloadMedia: vi.fn() } },
      ],
    }).compile();
    worker = mod.get(InboxWorker);
    inbox = mod.get(getModelToken(InboundMessage.name));
    vendors = mod.get(getModelToken(Vendor.name));
    leads = mod.get(getModelToken(LeadLink.name));
    events = mod.get(getModelToken(SearchEvent.name));
    contacts = mod.get(getModelToken(Contact.name));
    await Promise.all([vendors.init(), inbox.init(), events.init(), leads.init(), contacts.init()]);
    close = async () => { await mod.close(); await mongod.stop(); };
  }, 120_000);
  afterAll(() => close());
  beforeEach(async () => {
    classify.mockReset(); sendText.mockReset(); sendText.mockResolvedValue({ wamid: 'x' });
    await Promise.all([inbox, vendors, leads, events, contacts].map((m) => (m as Model<never>).deleteMany({})));
  });

  const registerWig = () => classify.mockResolvedValueOnce(intent({
    intent: 'register_vendor', itemDescription: 'human hair wigs', category: 'hair', area: 'Abak Road',
    vendorName: 'Ada Hair', keywords: ['wig', 'human hair'], priceMinNaira: 5000, priceMaxNaira: 40000,
  }));

  it('registers a vendor, then finds them for a buyer with a tracked link', async () => {
    registerWig();
    await put('2348011111111', 'I sell wigs');
    await drain();
    const v = await vendors.findOne({ waId: '2348011111111' }).lean();
    expect(v?.listings).toHaveLength(1);
    expect(v?.listings[0]).toMatchObject({ priceMinKobo: 500000, priceMaxKobo: 4000000 });

    classify.mockResolvedValueOnce(intent({ intent: 'search', keywords: ['wig'], itemDescription: 'wig' }));
    await put('2348022222222', 'wig dey?');
    await drain();
    const reply = sendText.mock.calls.at(-1)![1] as string;
    expect(reply).toContain('Ada Hair');
    expect(reply).toContain('₦5,000 - ₦40,000');
    expect(reply).toContain('https://wa.me/2348011111111');
    expect(await leads.countDocuments()).toBe(1);
    expect(await events.findOne({ resultCount: 1 })).not.toBeNull();
  });

  it('logs an empty search as missed demand and tells the buyer', async () => {
    classify.mockResolvedValueOnce(intent({ intent: 'search', keywords: ['generator'], itemDescription: 'generator' }));
    await put('2348022222222', 'generator');
    await drain();
    expect(sendText.mock.calls.at(-1)![1]).toContain("couldn't find");
    expect(await events.countDocuments({ resultCount: 0 })).toBe(1);
  });

  it('does not show a vendor to themselves', async () => {
    registerWig();
    await put('2348011111111', 'I sell wigs');
    classify.mockResolvedValueOnce(intent({ intent: 'search', keywords: ['wig'], itemDescription: 'wig' }));
    await put('2348011111111', 'wig');
    await drain();
    expect(sendText.mock.calls.at(-1)![1]).toContain("couldn't find");
  });

  it('retry after a failed send does not duplicate the listing', async () => {
    registerWig();
    sendText.mockRejectedValueOnce(new Error('network'));
    const m = await put('2348011111111', 'I sell wigs');
    await drain();
    expect((await vendors.findOne({ waId: '2348011111111' }))?.listings).toHaveLength(1);
    // Simulate lock timeout so it is retried
    await inbox.updateOne({ _id: m._id }, { $set: { lockedAt: new Date(Date.now() - 10 * 60_000) } });
    registerWig();
    await drain();
    expect((await vendors.findOne({ waId: '2348011111111' }))?.listings).toHaveLength(1);
    expect((await inbox.findById(m._id))?.status).toBe('done');
  });

  it('marks a poison message failed after max attempts and sends a fallback', async () => {
    classify.mockRejectedValue(new Error('model down'));
    const m = await put('2348011111111', 'hello');
    for (let i = 0; i < MAX_ATTEMPTS; i++) {
      await drain();
      await inbox.updateOne({ _id: m._id }, { $set: { lockedAt: new Date(Date.now() - 10 * 60_000) } });
    }
    expect((await inbox.findById(m._id))?.status).toBe('failed');
    expect(sendText.mock.calls.at(-1)![1]).toContain("couldn't process");
  });

  it('two workers never claim the same message', async () => {
    classify.mockResolvedValue(intent({ intent: 'help' }));
    await put('2348033333333', 'hi');
    const [a, b] = await Promise.all([worker.tick(), worker.tick()]);
    expect([a, b].filter(Boolean)).toHaveLength(1);
    expect(sendText).toHaveBeenCalledTimes(1);
  });

  it('shows the data notice once, on first contact only', async () => {
    classify.mockResolvedValue(intent({ intent: 'help' }));
    await put('2348044444444', 'hi'); await drain();
    await put('2348044444444', 'hi again'); await drain();
    expect(sendText.mock.calls[0][1]).toContain('DELETE MY DATA');
    expect(sendText.mock.calls[1][1]).not.toContain('stores your WhatsApp number');
  });

  it('DELETE MY DATA erases vendor, searches, links and messages', async () => {
    registerWig();
    await put('2348011111111', 'I sell wigs'); await drain();
    await put('2348011111111', 'delete my data'); await drain();
    expect(await vendors.countDocuments({ waId: '2348011111111' })).toBe(0);
    expect(await contacts.countDocuments({ waId: '2348011111111' })).toBe(0);
    expect(await inbox.countDocuments({ waId: '2348011111111', body: { $ne: null } })).toBe(0);
    expect(sendText.mock.calls.at(-1)![1]).toContain('erased');
  });

  it('drops messages from a sender over the rate limit without replying', async () => {
    classify.mockResolvedValue(intent({ intent: 'help' }));
    for (let i = 0; i < 17; i++) await put('2348055555555', `m${i}`);
    await drain();
    expect(sendText.mock.calls.length).toBeLessThanOrEqual(15);
    expect(await inbox.countDocuments({ waId: '2348055555555', status: 'done' })).toBe(17);
  });
});
