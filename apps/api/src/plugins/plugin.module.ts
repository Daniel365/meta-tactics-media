import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module';
import { KnowledgeModule } from '../knowledge/knowledge.module';
import { PluginController } from './plugin.controller';
import { PluginService } from './plugin.service';

/**
 * 插件生态（用户端）：系统只提供目录、接入规范与连接检测，
 * 插件由用户自行安装到本机/浏览器后回连；管理端不配置、不上下架、不管控插件。
 * 内置知识连接器插件（ima/Obsidian/飞书）也在此维护：状态与启停委托
 * KnowledgeService（单一真相在知识连接器），插件中心不另存配置。
 * 技能与插件分开（George 2026-12-30 定版）：技能中心独立保留，
 * 本模块不并入技能、不动技能数据。
 */
@Module({
  imports: [AuthModule, KnowledgeModule],
  controllers: [PluginController],
  providers: [PluginService],
  exports: [PluginService],
})
export class PluginModule {}
