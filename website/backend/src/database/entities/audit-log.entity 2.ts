import { Column, CreateDateColumn, Entity, PrimaryGeneratedColumn } from 'typeorm';

/**
 * Aggregate audit log: route, status, latency ONLY. Never message content,
 * never query text, never personal data (privacy by design / GDPR minimization).
 */
@Entity('audit_logs')
export class AuditLog {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  @Column()
  route: string;

  @Column()
  status: number;

  @Column('float')
  latencyMs: number;

  @CreateDateColumn()
  createdAt: Date;
}
