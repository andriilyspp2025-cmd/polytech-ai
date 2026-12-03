import { Column, CreateDateColumn, Entity, ManyToOne, PrimaryGeneratedColumn } from 'typeorm';
import { Conversation } from './conversation.entity';

/** Only written when the user explicitly enabled "save history" (consent). */
@Entity('messages')
export class Message {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  @ManyToOne(() => Conversation, (c) => c.messages, { onDelete: 'CASCADE' })
  conversation: Conversation;

  @Column()
  conversationId: string;

  @Column()
  role: string; // 'user' | 'assistant' | 'tool'

  @Column('text')
  content: string;

  @Column({ type: 'jsonb', nullable: true })
  sources?: string[];

  @CreateDateColumn()
  createdAt: Date;
}
