import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { AgentService, AgentResult } from '../agent/agent.service';
import { User } from '../database/entities/user.entity';
import { Conversation } from '../database/entities/conversation.entity';
import { Message } from '../database/entities/message.entity';

/**
 * Chat orchestration. Privacy: by default NOTHING is persisted — the user's
 * saveHistory flag (explicit consent, GDPR Art. 7) gates all writes to
 * conversations/messages.
 */
@Injectable()
export class ChatService {
  constructor(
    private readonly agent: AgentService,
    @InjectRepository(User) private users: Repository<User>,
    @InjectRepository(Conversation) private conversations: Repository<Conversation>,
    @InjectRepository(Message) private messages: Repository<Message>,
  ) {}

  async chat(user: User, message: string, history: Array<{ role: 'user' | 'assistant'; content: string }> = [], lang?: string) {
    const result: AgentResult = await this.agent.run(
      message,
      history.map((h) => ({ role: h.role, content: h.content })),
    );
    const effectiveLang = lang || result.lang;

    if (user.saveHistory) {
      await this.persist(user, message, result);
    }
    return { ...result, lang: effectiveLang, saved: user.saveHistory };
  }

  private async persist(user: User, message: string, result: AgentResult) {
    let conv = await this.conversations.findOne({
      where: { userId: user.id },
      order: { createdAt: 'DESC' },
    });
    if (!conv) {
      conv = this.conversations.create({ userId: user.id, title: message.slice(0, 60) });
      await this.conversations.save(conv);
    }
    await this.messages.save(this.messages.create({ conversationId: conv.id, role: 'user', content: message }));
    await this.messages.save(
      this.messages.create({ conversationId: conv.id, role: 'assistant', content: result.answer, sources: result.sources }),
    );
  }

  async getHistory(user: User) {
    if (!user.saveHistory) return { enabled: false, conversations: [] };
    const convs = await this.conversations.find({
      where: { userId: user.id },
      relations: ['messages'],
      order: { createdAt: 'DESC' },
      take: 20,
    });
    return {
      enabled: true,
      conversations: convs.map((c) => ({
        id: c.id,
        title: c.title,
        createdAt: c.createdAt,
        messages: (c.messages || [])
          .sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime())
          .map((m) => ({ role: m.role, content: m.content, sources: m.sources || [] })),
      })),
    };
  }

  async setSaveHistory(user: User, value: boolean) {
    await this.users.update({ id: user.id }, { saveHistory: value });
    return { saveHistory: value };
  }
}
