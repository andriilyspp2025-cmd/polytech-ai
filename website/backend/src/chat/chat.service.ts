import { BadRequestException, Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { createHash } from 'crypto';
import { AgentService, AgentResult } from '../agent/agent.service';
import { User } from '../database/entities/user.entity';
import { Conversation } from '../database/entities/conversation.entity';
import { Message } from '../database/entities/message.entity';
import { Session } from '../database/entities/session.entity';
import { ChatDto } from './dto/chat.dto';
import { config } from '../config';
import { deriveKey, decrypt, encrypt, toStored, EncBlob } from '../common/e2e';
import {
  KEM_ALG, getServerKeys, kemDecapsulate, deriveKeyV2, unb64, canonicalEncBlob, signCanonical,
} from '../common/pqc';
import { isDanger, isExamCheat, dangerReply, cheatReply } from '../common/danger';
import { detectLang } from '../rag/text';

/**
 * Chat orchestration with E2E-encrypted prompts:
 *  - `enc` prompt is decrypted in memory with HKDF(sessionToken); plaintext is
 *    never logged and (when history is on) only ciphertext is persisted.
 *  - the answer is re-encrypted before leaving the process.
 * Privacy: by default NOTHING is persisted; `saveHistory` (explicit consent)
 * gates all writes, and those writes store ciphertext only.
 */
@Injectable()
export class ChatService {
  constructor(
    private readonly agent: AgentService,
    @InjectRepository(User) private users: Repository<User>,
    @InjectRepository(Conversation) private conversations: Repository<Conversation>,
    @InjectRepository(Message) private messages: Repository<Message>,
    @InjectRepository(Session) private sessions: Repository<Session>,
  ) {}

  async chat(user: User, token: string, dto: ChatDto) {
    let key = deriveKey(token);
    let isV2 = false;

    let message: string;
    if (dto.enc && dto.pqc?.alg === KEM_ALG) {
      // Post-quantum hybrid v2: ML-KEM-768 + HKDF + AES-256-GCM
      const serverKeys = getServerKeys();
      try {
        const pqSecret = kemDecapsulate(serverKeys.kemSk, dto.pqc.ct);
        key = deriveKeyV2(token, pqSecret, unb64(dto.pqc.ct));
        message = decrypt(key, dto.enc as EncBlob);
        isV2 = true;
      } catch {
        throw new BadRequestException('Cannot decrypt prompt (PQC v2)');
      }
    } else if (dto.enc) {
      if (config.e2e.pqcEnforce) {
        throw new BadRequestException('E2E_PQC_ENFORCE=true: send pqc (ML-KEM-768) together with enc');
      }
      try {
        message = decrypt(key, dto.enc as EncBlob);
      } catch {
        throw new BadRequestException('Cannot decrypt prompt (bad key or tampered payload)');
      }
    } else {
      if (config.e2e.enforce || config.e2e.pqcEnforce) {
        throw new BadRequestException('Encrypted prompt required (enc' + (config.e2e.pqcEnforce ? ' + pqc' : '') + ')');
      }
      message = dto.message || '';
    }
    if (!message.trim()) throw new BadRequestException('message is required');

    const lang = detectLang(message);

    // DANGER GUARD: harm/illegal requests -> red termination + session revoked. No LLM, no sources.
    if (isDanger(message)) {
      await this.sessions.delete({ tokenHash: createHash('sha256').update(token).digest('hex') }).catch(() => void 0);
      const d = dangerReply(lang);
      const payload = { ...d, sources: [], toolCalls: [], lang };
      if (isV2) {
        const enc = encrypt(key, JSON.stringify(payload));
        const sig = signCanonical(getServerKeys().sigSk, canonicalEncBlob(enc.iv, enc.tag, enc.ct));
        return { v: 2, enc, sig, sigAlg: 'ML-DSA-65' };
      }
      return dto.enc ? { enc: encrypt(key, JSON.stringify(payload)) } : payload;
    }

    // EXAM/TEST CHEATING: refuse (no termination) — offer prep help instead.
    if (isExamCheat(message)) {
      const cr = cheatReply(lang);
      const payload = { ...cr, sources: [], toolCalls: [], lang };
      if (isV2) {
        const enc = encrypt(key, JSON.stringify(payload));
        const sig = signCanonical(getServerKeys().sigSk, canonicalEncBlob(enc.iv, enc.tag, enc.ct));
        return { v: 2, enc, sig, sigAlg: 'ML-DSA-65' };
      }
      return dto.enc ? { enc: encrypt(key, JSON.stringify(payload)) } : payload;
    }

    const result: AgentResult = await this.agent.run(
      message,
      (dto.history || []).map((h) => ({ role: h.role, content: h.content })),
    );
    const effectiveLang = dto.lang || result.lang;

    if (user.saveHistory) {
      await this.persist(user, message, result, key, dto.storeEnc as EncBlob | undefined);
    }

    const payload = {
      answer: result.answer,
      sources: result.sources,
      toolCalls: result.toolCalls,
      lang: effectiveLang,
      saved: user.saveHistory,
    };
    // encrypted in → encrypted out; v2 responses are additionally ML-DSA-65-signed;
    // plaintext in → plaintext out (E2E_ENFORCE gates the latter)
    if (isV2) {
      const enc = encrypt(key, JSON.stringify(payload));
      const sig = signCanonical(getServerKeys().sigSk, canonicalEncBlob(enc.iv, enc.tag, enc.ct));
      return { v: 2, enc, sig, sigAlg: 'ML-DSA-65' };
    }
    return dto.enc ? { enc: encrypt(key, JSON.stringify(payload)) } : payload;
  }

  private async persist(user: User, message: string, result: AgentResult, key: Buffer, storeEnc?: EncBlob) {
    let conv = await this.conversations.findOne({
      where: { userId: user.id },
      order: { createdAt: 'DESC' },
    });
    if (!conv) {
      conv = this.conversations.create({ userId: user.id, title: '🔒 ' + new Date().toISOString() });
      await this.conversations.save(conv);
    }
    // store ONLY ciphertext: client-provided blob if given, else encrypted under the session key
    const userStored = storeEnc ? toStored(storeEnc) : toStored(encrypt(key, message));
    const aiStored = toStored(encrypt(key, JSON.stringify({ answer: result.answer, sources: result.sources })));
    await this.messages.save(this.messages.create({ conversationId: conv.id, role: 'user', content: userStored }));
    await this.messages.save(this.messages.create({ conversationId: conv.id, role: 'assistant', content: aiStored, sources: result.sources }));
  }

  async getHistory(user: User) {
    if (!user.saveHistory) return { enabled: false, conversations: [] };
    const convs = await this.conversations.find({
      where: { userId: user.id },
      relations: ['messages'],
      order: { createdAt: 'DESC' },
      take: 20,
    });
    // return stored blobs verbatim — the server never decrypts them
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
