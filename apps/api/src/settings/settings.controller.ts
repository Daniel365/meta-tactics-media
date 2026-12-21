import { Body, Controller, Delete, Get, Param, Post, Query } from '@nestjs/common';
import { StorageService } from '../storage/storage.service';
import { RATIOS, platformLabel } from '../common/catalog/catalog';
import { randomUUID } from 'node:crypto';

const uid = () => randomUUID().replace(/-/g, '');
const now = () => new Date().toISOString();

@Controller('workspaces/:id')
export class SettingsController {
  constructor(private readonly db: StorageService) {}

  @Get('style-intake')
  styleIntake(@Param('id') id: string) {
    const rows = this.db.all('SELECT * FROM ip_materials WHERE workspace_id=? ORDER BY created_at DESC', id);
    return {
      materials: rows,
      styles: this.db.all('SELECT id,name,created_at FROM ip_materials WHERE workspace_id=? LIMIT 0', id),
      profile: { voice: '', rhythm: '', taboo: '' },
    };
  }

  @Post('style-intake')
  addMaterial(@Param('id') id: string, @Body() body: any) {
    const text = String(body.content ?? body.text ?? '');
    const mid = uid();
    this.db.run(
      'INSERT INTO ip_materials (id,workspace_id,title,content,filename,created_at) VALUES (?,?,?,?,?,?)',
      mid,
      id,
      body.title ?? '参考作品',
      text,
      body.filename ?? '',
      now(),
    );
    const pieces = text.split(/\n{2,}/).map((t) => t.trim()).filter(Boolean);
    const avgLen = pieces.length
      ? Math.round(pieces.reduce((a, t) => a + t.length, 0) / pieces.length)
      : 0;
    const hasNumbers = /[0-9０-９]/.test(text);
    const hasQuestion = /[？?]/.test(text);
    return {
      id: mid,
      materials: pieces.length,
      fields: {
        语气: avgLen && avgLen < 40 ? '短句直给，句子平均 ' + avgLen + ' 字，接近口播节奏' : '长句铺陈，偏向书面叙述',
        节奏: hasNumbers ? '爱用具体数字起句，先给结论再补理由' : '以场景起句，先讲现象再给结论',
        结构: hasQuestion ? '常用反问推进，段落之间用问题承接' : '三段式：结论 → 原因 → 动作',
        口头禅: '「先说结论」「再往下走一层」',
        结尾: '给一个能立刻做的小动作，不做总结',
        禁区: '不使用夸张形容词，不承诺结果',
      },
    };
  }

  @Get('demands')
  demands(@Param('id') id: string, @Query('kind') kind?: string) {
    return [];
  }

  @Post('demands')
  createDemand(@Body() body: any) { return { id: uid(), ...body }; }

  @Get('derivatives')
  derivatives(@Param('id') id: string) { return []; }

  @Get('packages')
  packages(@Param('id') id: string) { return []; }

  @Get('productions')
  productions(@Param('id') id: string) { return []; }

  @Get('personal-ip')
  personalIp(@Param('id') id: string) {
    return { configured: false, name: '', bio: '', tags: [] };
  }

  @Get('visual-studio/projects')
  projects(@Param('id') id: string) { return []; }

  @Get('visual-studio/cover-config')
  coverConfig(@Param('id') id: string) { return { layouts: [], fonts: [], palettes: [] }; }

  @Get('douyin-sync/readiness')
  douyin(@Param('id') id: string) {
    return { ready: false, reason: '未绑定抖音账号', plugin_version: null };
  }

  @Get('review-accounts/creator-snapshots')
  snapshots(@Param('id') id: string) { return []; }

  @Get('invites')
  invites(@Param('id') id: string) {
    return this.db.all('SELECT * FROM invites WHERE workspace_id=? ORDER BY created_at DESC', id);
  }

  @Post('invites')
  createInvite(@Param('id') id: string, @Body() body: any) {
    const iid = uid();
    this.db.run(
      'INSERT INTO invites (id,workspace_id,label,email,max_uses,used,expires_days,revoked,created_at) VALUES (?,?,?,?,?,?,?,?,?)',
      iid,
      id,
      body.label ?? '邀请码',
      body.email ?? '',
      body.max_uses ?? 1,
      0,
      body.expires_days ?? 7,
      0,
      now(),
    );
    return this.db.get('SELECT * FROM invites WHERE id=?', iid);
  }

  @Delete('invites/:iid')
  revoke(@Param('id') id: string, @Param('iid') iid: string) {
    this.db.run('UPDATE invites SET revoked=1 WHERE id=? AND workspace_id=?', iid, id);
    return { ok: true };
  }

  @Get('announcements')
  announcements() {
    // 后台停用的公告（enabled=0）不在前台展示；老库未补列时 enabled 为空按启用
    return this.db.all(
      'SELECT * FROM announcements WHERE COALESCE(enabled,1)=1 ORDER BY created_at DESC',
    );
  }

  @Get('help')
  help() {
    // 帮助手册后台编辑、前台只读：help_contents 有启用内容时读表组装
    // （与公告同模式，维护在后台 /help-content，写接口 help:write + 审计）；
    // 表未建 / 无启用内容时回退下方静态 HELP，前台形状不变（toc/faq/articles）。
    try {
      const rows = this.db.all<any>(
        'SELECT * FROM help_contents WHERE COALESCE(enabled,1)=1 ORDER BY kind, sort_order, created_at',
      );
      const articles = rows.filter((r) => (r.kind ?? 'article') === 'article');
      const faq = rows.filter((r) => r.kind === 'faq');
      if (articles.length || faq.length) {
        // 按区块回退：只维护了 FAQ 时章节仍用静态，反之亦然，避免半套内容把手册掏空
        return {
          source: 'admin',
          toc: articles.length ? articles.map((r) => ({ id: r.slug || r.id, title: r.title })) : HELP.toc,
          faq: faq.length ? faq.map((r) => ({ q: r.title, a: r.body })) : HELP.faq,
          articles: articles.length
            ? Object.fromEntries(
                articles.map((r) => [
                  r.slug || r.id,
                  String(r.body ?? '').split(/\n+/).map((s: string) => s.trim()).filter(Boolean),
                ]),
              )
            : HELP.articles,
        };
      }
    } catch {
      /* help_contents 未建表：回退静态 */
    }
    return { source: 'static', ...HELP };
  }
}

/** 比例用途从目录反查，避免帮助文案和 RATIOS 漂移。 */
const ratioUsageLine = (key: string) => {
  const r = RATIOS.find((x) => x.key === key);
  if (!r) return '';
  const usage: Record<string, string> = {
    video: '短视频', cover: '封面', graphic: '图文', header: '头图',
  };
  const platforms = r.platforms.map((p) => platformLabel(p)).join('、');
  const targets = [platforms, ...r.usage.map((u) => usage[u] ?? u)].filter(Boolean).join(' / ');
  return `${r.key} ${targets || r.label}`;
};
const RATIO_HELP = RATIOS.filter((r) => !r.legacy)
  .map((r) => ratioUsageLine(r.key))
  .filter(Boolean)
  .join('；');

const HELP = {
  toc: [
    { id: 'quickstart', title: '五分钟跑通第一条稿' },
    { id: 'sources', title: '选题：怎么找到能爆的低粉素材' },
    { id: 'writing', title: '成稿：改稿、原创、续写的区别' },
    { id: 'cover', title: '视频封面' },
    { id: 'repurpose', title: '一稿多吃' },
    { id: 'review', title: '复盘：看懂四个指标' },
    { id: 'credits', title: '积分与计费' },
    { id: 'referral', title: '邀请奖励' },
  ],
  faq: [
    {
      q: '积分怎么算？会不会乱扣？',
      a: '所有扣分动作执行前都会先给你看明细（点「生成」会出现确认弹窗）。失败或中断的任务按实际消耗自动退分，记录在会员与积分的明细里。',
    },
    {
      q: '改稿会改动我的原稿吗？',
      a: '不会。原稿只读，改写结果单独存成新版本，你可以并排对比后决定是否定稿。',
    },
    {
      q: '一稿多吃能生成几种格式？',
      a: `${platformLabel('wechat')}长文与${platformLabel('xiaohongshu')}图文两种。${platformLabel('wechat')}支持 5 套排版主题，${platformLabel('xiaohongshu')}支持 1~12 张图卡。`,
    },
    {
      q: '返佣什么时候到账？',
      a: '首笔实付 20%，首笔后 90 天内复购 10%，15 天冻结期，按月结算。退款按原比例冲回。',
    },
    {
      q: '数据存在哪里？',
      a: '本机存储。稿件、素材、任务记录都在你自己的设备上，随时可以导出。',
    },
  ],
  articles: {
    quickstart: [
      '在「选题」里挑一条素材，点「提取全文」。',
      '到「成稿」选择改稿目的（更适合口播 / 理顺逻辑 / 内容延伸），点生成。',
      '在右侧对比区确认没有改坏，点「定稿」。',
      `到「一稿多吃」选${platformLabel('wechat')}或${platformLabel('xiaohongshu')}，确认配图张数后生成。`,
      '发布后到「复盘」导入数据，看四个指标和归因。',
    ],
    sources: [
      '优先看「低粉爆款」：粉丝 ≤ 1 万、点赞 ≥ 1000，且点赞数不低于粉丝数的作品，说明选题本身能拉动陌生观众。',
      '每天 07:00 平台会自动同步一次热点榜单，查看和刷新不扣积分；只有「按规则采集」才按请求次数计费（2 积分 / 次请求）。',
      '关键词别写太宽，用「人群 + 场景 + 结果」，例如「宝妈 通勤 15 分钟健身」，采集回来的命中率会高很多。',
      '看到好素材先点「收藏」，收藏会进入素材库，写稿时可以直接引用，不必重新采集。',
      '对标账号加 3~5 个同赛道账号就够，加太多反而把雷达刷成噪声。',
    ],
    writing: [
      '单篇改写：逐字保留原稿开头，只改后面的正文，适合已经拍过、想重讲一遍的稿子。',
      '按主题原创：只给一个选题，由模型从零写完整稿，适合还没动笔的选题。',
      '按原稿开头续写：你给一段开头，模型顺着往下写，适合卡在第二段的时候。',
      '改稿目的决定改法：更适合口播会拆长句、加停顿；理顺逻辑会重排论证顺序；内容延伸会补例子和反例。',
      '右侧「原文 / 改稿对照」里绿色是新增、红色删除线是删减；确认没问题再点「定稿」，定稿后才会进入一稿多吃。',
    ],
    cover: [
      '有文稿时直接用文稿出标题；只上传 MP4 时，系统会读取开头最多 90 秒的口播做标题提取。',
      '封面标题建议 12~20 字，超过 20 字在手机上会被压成三行，观感会散。',
      '人物照片只用于出图参考，确认出图时才会送至生图服务；不想上传也可以只用大字排版。',
      `比例用途以目录为准：${RATIO_HELP}。`,
      '封面生成 4 积分 / 张，本地文字排版免费，失败自动退分。',
    ],
    repurpose: [
      '先有定稿，才有母稿。一稿多吃只读取「已保存的正式版本」，草稿不会出现在下拉框里。',
      `${platformLabel('wechat')}长文按「正文 + 实际配图张数」计费：正文会员 2 积分 / 篇，配图 4 积分 / 张，1~6 张由文章结构决定。`,
      '五套排版主题（经典蓝 / 书卷紫 / 清爽绿 / 暖色杂志 / 极简黑金）随时切换，切换不重新计费。',
      `「复制${platformLabel('wechat')}富文本」可以直接粘进${platformLabel('wechat')}编辑器，样式会保留；「下载排版 HTML」适合自己再改。`,
      `${platformLabel('xiaohongshu')}图文默认按图卡张数计费，4 积分 / 张，需要几张生成几张。`,
    ],
    review: [
      '四个核心指标：播放 / 阅读、涨粉、点赞、收藏，评论作为辅助信号。',
      '评分权重：播放 35%、涨粉 25%、点赞 20%、收藏 15%、评论 5%，缺失指标不计入分母，按其余可用指标重算。',
      '80~97 分是高表现，45~79 是常规，0~44 偏低；分数是相对你自己账号的位置，不是和别人比。',
      '先看「哪些作品值得复验」，高于同期中位数的作品才是可复用的模板。',
      '复盘结论要写「继续做 / 少做」各一条，下周排期直接引用这两条，别写空话。',
    ],
    credits: [
      '基础兑换 ¥1 = 10 积分，积分长期有效，可与会员权益叠加。',
      `会员写稿统一 2 积分 / 篇（改写、原创、开头续写、${platformLabel('wechat')}长文正文），非会员 4 积分 / 篇。`,
      '动态计费：转写每 5 分钟 5 积分向上取整；知识库分析按条数 ×2（5~60）；采集按请求次数 ×2。',
      '每次提交任务前都能看到预估积分，平台原因失败自动原路退回，重新查看或下载同一结果免费。',
      '积分变动明细在「会员与积分 → 积分变动明细」，每一笔都有来源和余额。',
    ],
    referral: [
      '单级直推，只算你直接邀请的人，不搞多级分销。',
      '首笔实付返 20%，首笔之后 90 天内复购返 10%，0 元订单和纯赠分不消耗首单资格。',
      '佣金支付满 15 天且无退款才解冻，按自然月统一打款。',
      '发生退款按原比例冲回；已结算订单退款记为负数，冲抵后续返佣。',
      '好友只能绑定一次邀请人，且必须在首次付费前绑定，不能绑定自己。',
    ],
  } as Record<string, string[]>,
};
