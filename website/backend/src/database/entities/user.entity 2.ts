import { Column, CreateDateColumn, Entity, OneToMany, PrimaryGeneratedColumn, UpdateDateColumn } from 'typeorm';
import { Session } from './session.entity';
import { Conversation } from './conversation.entity';

/**
 * Minimal user record: only the @lpnu.ua email is required (access control).
 * `saveHistory=false` (default) means conversations are NEVER persisted.
 */
@Entity('users')
export class User {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  @Column({ unique: true })
  email: string;

  @Column({ nullable: true })
  displayName?: string;

  /** Explicit opt-in consent to persist conversations (GDPR Art. 7). Default: false. */
  @Column({ default: false })
  saveHistory: boolean;

  @CreateDateColumn()
  createdAt: Date;

  @UpdateDateColumn()
  lastLoginAt: Date;

  @OneToMany(() => Session, (s) => s.user)
  sessions: Session[];

  @OneToMany(() => Conversation, (c) => c.user)
  conversations: Conversation[];
}
