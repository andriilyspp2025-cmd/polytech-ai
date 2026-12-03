import { Module } from '@nestjs/common';
import { AgentService } from './agent.service';
import { RagModule } from '../rag/rag.module';

@Module({
  imports: [RagModule],
  providers: [AgentService], // Nest auto-invokes AgentService.onModuleInit()
  exports: [AgentService],
})
export class AgentModule {}
