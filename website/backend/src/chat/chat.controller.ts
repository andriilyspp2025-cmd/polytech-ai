import { Body, Controller, Get, Post, Req, UseGuards } from '@nestjs/common';
import { ChatService } from './chat.service';
import { ChatDto, SettingsDto } from './dto/chat.dto';
import { LpnuAuthGuard, AuthedRequest } from '../auth/lpnu-auth.guard';

@Controller('chat')
export class ChatController {
  constructor(private readonly chatService: ChatService) {}

  @UseGuards(LpnuAuthGuard)
  @Post()
  async postChat(@Req() req: AuthedRequest, @Body() dto: ChatDto) {
    return this.chatService.chat(req.user, dto.message, dto.history || [], dto.lang);
  }

  @UseGuards(LpnuAuthGuard)
  @Get('history')
  async history(@Req() req: AuthedRequest) {
    return this.chatService.getHistory(req.user);
  }

  /** Explicit consent switch for persisting conversations (GDPR Art. 7). Default off. */
  @UseGuards(LpnuAuthGuard)
  @Post('settings')
  async settings(@Req() req: AuthedRequest, @Body() dto: SettingsDto) {
    return this.chatService.setSaveHistory(req.user, !!dto.saveHistory);
  }
}
