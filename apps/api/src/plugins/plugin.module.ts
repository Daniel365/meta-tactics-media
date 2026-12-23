import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module';
import { PluginController } from './plugin.controller';
import { PluginService } from './plugin.service';

/**
 * 插件生态（用户端）：系统只提供目录、接入规范与连接检测，
 * 插件由用户自行安装到本机/浏览器后回连；管理端不配置、不上下架、不管控插件。
 */
@Module({
  imports: [AuthModule],
  controllers: [PluginController],
  providers: [PluginService],
  exports: [PluginService],
})
export class PluginModule {}
