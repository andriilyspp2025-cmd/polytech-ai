import { Column, CreateDateColumn, Entity, ManyToOne, OneToMany, PrimaryGeneratedColumn } from 'typeorm';
import { User } from './user.entity';
import { Message } from './message.entity';

/** Only written when the user explicitly enabled "save history" (consent). */
@Entity('conversations')
export class Conversation {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  @ManyToOne(() => User, (u) => u.conversations, { onDelete: 'CASCADE' })
  user: User;

  @Column()
  userId: string;

  @Column({ default: '' })
  title: string;

  @CreateDateColumn()
  createdAt: Date;

  @OneToMany(() => Message, (m) => m.conversation)
  messages: Message[];
}
