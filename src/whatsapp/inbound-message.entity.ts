import { Column, Entity, PrimaryGeneratedColumn } from 'typeorm';

@Entity({ name: 'inbound_messages' })
export class InboundMessage {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  @Column({ type: 'text', unique: true })
  wamid: string;

  @Column({ name: 'wa_id', type: 'text' })
  waId: string;

  @Column({ name: 'profile_name', type: 'text', nullable: true })
  profileName: string | null;

  @Column({ type: 'text' })
  type: string;

  @Column({ type: 'text', nullable: true })
  body: string | null;

  @Column({ type: 'jsonb' })
  payload: object;

  @Column({ type: 'text', default: 'received' })
  status: 'received' | 'processing' | 'done' | 'failed';

  @Column({ name: 'received_at', type: 'timestamptz', default: () => 'now()' })
  receivedAt: Date;

  @Column({ name: 'processed_at', type: 'timestamptz', nullable: true })
  processedAt: Date | null;
}
