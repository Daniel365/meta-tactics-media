<template>
  <!--
    选题操作抽屉（PRD §4.3）：选题拆解 / 文案分析 / 数据 三个 tab 共用这一个抽屉。
    卡片只 emit 动作，结果全部在这里呈现——关掉抽屉卡片回到原样，网格高度不变。
  -->
  <SideDrawer
    :model-value="open"
    size="lg"
    storage-key="sources-action"
    :close-on-click-modal="!busy"
    @update:model-value="emit('update:open', $event)"
  >
    <!-- 头部：素材摘要 + 三 tab。摘要常驻，切 tab 不丢上下文 -->
    <template #header>
      <div class="grid min-w-0 flex-1 gap-2">
        <div class="flex min-w-0 items-start gap-2.5">
          <CoverImage :asset="content.cover" :title="item?.title" :platform="content.platform" ratio="none" class="h-11 w-9 shrink-0 rounded-md" />
          <div class="grid min-w-0 flex-1 gap-0.5">
            <h2 class="truncate text-[14px] font-semibold leading-snug" :title="item?.title">{{ item?.title || '未命名素材' }}</h2>
            <div class="flex min-w-0 items-center gap-1.5 text-[11.5px] text-muted-foreground">
              <span class="shrink-0">{{ platformText }} · {{ FORM_LABEL[content.form] }}</span>
              <AuthorLine :author="content.author" class="min-w-0" />
            </div>
          </div>
          <!-- 查看原作：原来在卡片的 ⋯ 菜单里，菜单取消后挪到这里，跟着素材信息一起出现 -->
          <a
            v-if="item?.url"
            :href="item.url"
            target="_blank"
            rel="noopener"
            class="shrink-0 self-start rounded-md px-1.5 py-0.5 text-[11.5px] text-muted-foreground transition-colors hover:bg-secondary hover:text-foreground"
            data-drawer-original
          >查看原作 ↗</a>
        </div>
        <Tabs :model-value="tab" :tabs="tabs" data-drawer-tabs @update:model-value="setTab($event)" />
      </div>
    </template>

    <div class="grid gap-3.5">
      <!-- ===================== 选题拆解 ===================== -->
      <template v-if="tab === 'angles'">
        <!-- 状态条：记录优先（§4.4）。有记录 → 白看 + 显式「重新生成」；没记录 → 按钮带积分，不自动跑 -->
        <div class="flex flex-wrap items-center gap-2 rounded-lg border border-border bg-background/50 px-3 py-2" data-angle-status>
          <template v-if="angleRecord">
            <span class="text-[11.5px] text-muted-foreground">
              生成于 {{ fmtDate(angleRecord.created_at) }}
              <template v-if="angleRecord.seq > 1"> · 第 {{ angleRecord.seq }} 次生成</template>
              <template v-if="angles.credits"> · 消耗 {{ angles.credits }} 积分</template>
              <template v-if="evidenceLabel"> · 依据「{{ evidenceLabel }}」</template>
            </span>
            <span v-if="freshnessLabel" class="rounded-full bg-secondary px-2 py-0.5 text-[10.5px] text-muted-foreground">{{ freshnessLabel }}</span>
            <Button size="sm" variant="ghost" class="ml-auto h-6 text-[11px]" :disabled="busy" data-angle-regen @click="generateAngles">
              {{ busy ? busyLabel() : '重新生成' }}
            </Button>
          </template>
          <template v-else>
            <span class="text-[11.5px] text-muted-foreground">
              还没有拆解记录。生成一次会存下来，下次打开这条素材直接显示，不用再花积分。
            </span>
            <Button size="sm" variant="dark" class="ml-auto h-6 text-[11px]" :disabled="busy" data-angle-generate @click="generateAngles">
              {{ busy ? busyLabel() : `生成选题拆解 · ${anglePrice} 积分` }}
            </Button>
          </template>
        </div>

        <!-- 模式切换：切到已有记录的 mode 直接展示，没有就提示「这个方式还没有拆解过」，不自动跑 -->
        <div class="flex flex-wrap items-center gap-1.5">
          <button
            v-for="m in ANGLE_MODES"
            :key="m.key"
            type="button"
            :aria-pressed="angleMode === m.key"
            :class="cn(
              'rounded-full px-2.5 py-1 text-[11.5px] transition-colors',
              angleMode === m.key ? 'bg-foreground font-medium text-background' : 'border border-border text-muted-foreground hover:text-foreground',
            )"
            data-angle-mode
            @click="pickMode(m.key)"
          >{{ m.label }}</button>
        </div>

        <!--
          行业参数单独成块，落到模式按钮的下一行。
          原来输入框和 chip 跟两个模式按钮挤在同一个 flex-wrap 里：输入框被压成 w-40，
          chip 一换行就顶到按钮屁股后面，「这是行业参数」和「这是第三第四个模式」分不清。
          拆开之后模式切换是一条主线，行业是它的下级参数——
          用 bg-secondary/40 的浅底压成从属区域，圆角、描边、内边距都跟抽屉里其它区块一致。
        -->
        <div
          v-if="angleMode === 'hotspot'"
          class="grid gap-2 rounded-lg border border-border bg-secondary/40 px-3 py-2.5"
          data-angle-industry
        >
          <!-- 标签在左、输入占满剩余宽度：不再和按钮抢空间，手填行业时也不会只看到半句话 -->
          <div class="flex items-center gap-2">
            <span class="shrink-0 text-[11px] font-medium text-foreground">行业</span>
            <div class="min-w-0 flex-1">
              <Input
                :model-value="industry"
                placeholder="填你所在的行业，例如：餐饮、企业服务"
                aria-label="行业"
                class="h-7 text-[11.5px]"
                @update:model-value="industry = String($event)"
              />
            </div>
          </div>
          <!--
            提示行常驻，不随输入消失：空着时教怎么填，填了以后说明这个值会怎么被用掉。
            两句话都只占一行高度，切换时行高不跳，抽屉不会抖一下。
          -->
          <p class="text-[10.5px] leading-relaxed text-muted-foreground">
            <template v-if="industry.trim()">
              切口会往「{{ industry.trim() }}」靠，生成时按这个行业取材。
            </template>
            <template v-else>
              填你所在的行业，切口会往这个方向靠；也可以直接点下面的常用行业。
            </template>
          </p>
          <!-- 常用行业：换行时用 gap-y-2 拉开行距，否则两排 chip 会粘成一坨看不出是两组 -->
          <div class="flex flex-wrap gap-x-1.5 gap-y-2">
            <button
              v-for="chip in INDUSTRY_CHIPS"
              :key="chip"
              type="button"
              :aria-pressed="industry === chip"
              :class="cn(
                'rounded-full border px-2 py-0.5 text-[10.5px] transition-colors',
                industry === chip
                  ? 'border-foreground/40 bg-background font-medium text-foreground'
                  : 'border-border text-muted-foreground hover:border-accent hover:text-foreground',
              )"
              @click="industry = chip"
            >{{ chip }}</button>
          </div>
        </div>

        <!-- 该 mode 没有记录：说清楚，给按钮，不自动跑 -->
        <!-- 生成中：秒数在跳，说明还活着。实测一次要 39 秒，只写「生成中」会被当成卡死 -->
        <div v-if="busy" class="grid gap-1 rounded-lg border border-border bg-secondary/40 px-3 py-2.5" data-angle-progress>
          <p class="text-[11.5px] font-medium text-foreground" role="status">
            模型正在拆解原作并生成切口 · 已用 {{ elapsed }} 秒
          </p>
          <p class="text-[10.5px] leading-relaxed text-muted-foreground">
            通常需要 30～60 秒。可以关掉抽屉去做别的，结果会存下来，下次打开直接显示。
          </p>
        </div>

        <!-- 生成中不显示空态：否则「还没有拆解过」和上方进度条同时出现，自相矛盾 -->
        <div v-if="!angles && !busy" class="grid gap-2 rounded-lg border border-dashed border-border px-3 py-3 text-[11.5px] leading-relaxed text-muted-foreground">
          <p>
            {{ angleMode === 'hotspot' ? '这个方式还没有拆解过（热点+行业切入）。' : '这个方式还没有拆解过（爆款衍生）。' }}
            <template v-if="!canRun">
              {{ angleMode === 'hotspot' ? '先填一个行业，再点生成。' : '' }}
            </template>
          </p>
          <p v-if="!hasFulltext">这条素材只有标题，切口依据较弱；先「提取全文」再拆解会更准。</p>
          <div class="flex flex-wrap gap-1.5">
            <Button v-if="!hasFulltext" size="sm" class="h-6 text-[11px]" :disabled="extracting" @click="emit('extract', item)">
              {{ extracting ? '排队/提取中…' : '先提取全文' }}
            </Button>
            <Button size="sm" variant="dark" class="h-6 text-[11px]" :disabled="!canRun || busy" @click="generateAngles">
              {{ busy ? busyLabel() : `生成 · ${anglePrice} 积分` }}
            </Button>
          </div>
        </div>

        <!-- busy 且还没有记录时两段都不渲染，只留上面的进度条；否则 v-else 会读到 null.angles -->
        <template v-else-if="angles">
          <!-- 模型没回内容：如实说明，本次不计费 -->
          <p v-if="angles.model_note" class="rounded-md border border-amber-500/30 bg-amber-500/8 px-2.5 py-1.5 text-[11.5px] leading-relaxed text-amber-700" data-angle-model-note>
            {{ angles.model_note }}
          </p>

          <!-- ① 原作参考 -->
          <section class="grid gap-1.5 rounded-lg border border-border bg-card px-3 py-2.5" data-angle-origin>
            <p class="text-[10.5px] font-medium uppercase tracking-[0.12em] text-muted-foreground">原作参考</p>
            <div class="flex flex-wrap items-center gap-x-2 gap-y-1 text-[11.5px] text-muted-foreground">
              <span class="font-medium text-foreground">{{ platformText }}</span>
              <AuthorLine :author="content.author" />
              <span v-if="item?.published_at">{{ fmtDate(item.published_at) }} 发布</span>
              <StatsLine :content="content" variant="full" />
              <a v-if="item?.url" :href="item.url" target="_blank" rel="noopener" class="ml-auto underline decoration-border underline-offset-4 hover:text-foreground">查看原作 ↗</a>
            </div>
            <details v-if="hasFulltext" class="mt-0.5">
              <summary class="cursor-pointer text-[11px] text-muted-foreground hover:text-foreground">原作开头与完整文稿</summary>
              <p class="mt-1 text-[11px] leading-relaxed text-muted-foreground">{{ excerpt }}</p>
              <pre class="mt-1 max-h-56 overflow-auto whitespace-pre-wrap rounded-md bg-secondary/50 p-2 text-[11px] leading-relaxed text-foreground/80">{{ fulltext }}</pre>
            </details>
          </section>

          <!-- ② 原作拆解 -->
          <section class="grid gap-1.5 rounded-lg border border-border bg-card px-3 py-2.5" data-angle-analysis>
            <p class="text-[10.5px] font-medium uppercase tracking-[0.12em] text-muted-foreground">
              原作拆解 · {{ angleMode === 'hotspot' ? '热点+行业切入' : '爆款衍生' }}
            </p>
            <p v-if="analysis.theme" class="text-[12px] leading-relaxed text-foreground"><b>原作主题：</b>{{ analysis.theme }}</p>

            <!-- viral -->
            <template v-if="angleMode === 'viral'">
              <div v-if="analysis.factors?.length">
                <p class="text-[11px] font-semibold text-foreground">爆款因素</p>
                <ul class="mt-0.5 grid gap-0.5 text-[11.5px] leading-relaxed text-muted-foreground">
                  <li v-for="(f, i) in analysis.factors" :key="`f${i}`">· {{ f }}</li>
                </ul>
              </div>
              <div v-if="analysis.composition?.length">
                <p class="text-[11px] font-semibold text-foreground">爆款构成</p>
                <ul class="mt-0.5 grid gap-0.5 text-[11.5px] leading-relaxed text-muted-foreground">
                  <li v-for="(f, i) in analysis.composition" :key="`c${i}`">· {{ f }}</li>
                </ul>
              </div>
              <p v-if="analysis.format" class="text-[11.5px] leading-relaxed text-muted-foreground"><b class="text-foreground">原作风格与形式：</b>{{ analysis.format }}</p>
            </template>

            <!-- hotspot -->
            <template v-else>
              <p v-if="analysis.event" class="text-[11.5px] leading-relaxed text-muted-foreground"><b class="text-foreground">素材中的关键热点：</b>{{ analysis.event }}</p>
              <p v-if="analysis.industry_angle" class="text-[11.5px] leading-relaxed text-muted-foreground"><b class="text-foreground">与「{{ angles.industry || industry || '该行业' }}」的关联：</b>{{ analysis.industry_angle }}</p>
            </template>

            <p class="text-[10.5px] leading-relaxed text-muted-foreground/80" data-angle-evidence-note>
              {{ angles.evidence_note || angles.basis_note || '' }}
              <template v-if="angleMode === 'hotspot'">热点依据来自所选素材，行业应用为待验证的选题方向。</template>
              <template v-else>走红因素是基于可见内容的推测。</template>
            </p>
          </section>

          <!-- ③ 衍生选题 -->
          <section class="grid gap-2" data-angle-topics>
            <p class="text-[10.5px] font-medium uppercase tracking-[0.12em] text-muted-foreground">衍生选题 · {{ topics.length }} 条</p>
            <article
              v-for="(t, i) in topics"
              :key="`t${i}`"
              class="grid gap-1.5 rounded-lg border border-border bg-card px-3 py-2.5"
              :data-angle-topic="i"
            >
              <p class="text-[12.5px] font-semibold leading-snug">
                <span class="mr-1 font-mono text-[10.5px] text-muted-foreground">衍生 {{ i + 1 }}</span>{{ t.title }}
              </p>
              <p v-if="t.angle" class="text-[11.5px] leading-relaxed text-muted-foreground">
                <b class="text-foreground">{{ angleMode === 'hotspot' ? '行业切入点' : '衍生角度' }}：</b>{{ t.angle }}
              </p>
              <p v-if="t.method" class="text-[11.5px] leading-relaxed text-muted-foreground"><b class="text-foreground">具体做法：</b>{{ t.method }}</p>
              <p v-if="t.treatment" class="text-[11.5px] leading-relaxed text-muted-foreground"><b class="text-foreground">主拍法：</b>{{ t.treatment }}</p>
              <p v-if="t.on_screen" class="text-[11.5px] leading-relaxed text-muted-foreground"><b class="text-foreground">镜头里要给观众看什么：</b>{{ t.on_screen }}</p>

              <details class="rounded-md bg-secondary/40 px-2 py-1.5">
                <summary class="cursor-pointer text-[11px] text-muted-foreground hover:text-foreground">查看选题细节与原作依据</summary>
                <dl class="mt-1 grid gap-1 text-[11px] leading-relaxed text-muted-foreground">
                  <div v-if="t.theme"><dt class="inline font-medium text-foreground">主题：</dt><dd class="inline">{{ t.theme }}</dd></div>
                  <div v-if="t.audience"><dt class="inline font-medium text-foreground">受众与场景：</dt><dd class="inline">{{ t.audience }}</dd></div>
                  <div v-if="t.contents?.length">
                    <dt class="font-medium text-foreground">包含内容：</dt>
                    <dd>{{ t.contents.join('；') }}</dd>
                  </div>
                  <div v-if="t.rules?.length">
                    <dt class="font-medium text-foreground">制作规则：</dt>
                    <dd>{{ t.rules.join('；') }}</dd>
                  </div>
                  <div v-if="t.evidence">
                    <dt class="font-medium text-foreground">原作依据：</dt>
                    <dd><blockquote class="border-l-2 border-primary/40 pl-2 text-foreground/80">{{ t.evidence }}</blockquote></dd>
                  </div>
                </dl>
                <p v-if="t.evidence_dropped" class="text-[10px] text-muted-foreground/70" data-angle-evidence-dropped>依据未在原作中找到，已隐藏</p>
              </details>

              <div class="flex flex-wrap items-center gap-1.5 border-t border-border pt-1.5">
                <Button size="sm" class="h-6 text-[11px]" data-angle-write @click="writeFrom(t)">按这个切口写稿 →</Button>
                <Button size="sm" variant="ghost" class="h-6 text-[11px]" @click="copyTopic(t)">复制选题</Button>
              </div>
            </article>

            <!-- 切口为空：说明是哪种空 -->
            <p v-if="!topics.length" class="rounded-lg border border-dashed border-border px-3 py-3 text-[11.5px] leading-relaxed text-muted-foreground">
              {{ angleMode === 'hotspot'
                ? '当前素材与这个行业缺少可核实的切入点，可以更换行业。'
                : '这条素材暂未找到有足够依据的衍生切口。可以换一条素材，或先补全正文。' }}
            </p>
          </section>
        </template>
      </template>

      <!-- ===================== 文案分析 ===================== -->
      <template v-else-if="tab === 'copy'">
        <div class="flex flex-wrap items-center gap-2 rounded-lg border border-border bg-background/50 px-3 py-2" data-copy-status>
          <template v-if="copyRecord">
            <span class="text-[11.5px] text-muted-foreground">
              生成于 {{ fmtDate(copyRecord.created_at) }}
              <template v-if="copy.credits"> · 消耗 {{ copy.credits }} 积分</template>
            </span>
            <Button size="sm" variant="ghost" class="ml-auto h-6 text-[11px]" :disabled="busy" data-copy-regen @click="generateCopy">
              {{ busy ? busyLabel('分析中') : '重新生成' }}
            </Button>
          </template>
          <template v-else>
            <span class="text-[11.5px] text-muted-foreground">
              还没有分析记录。结构拆解是本地规则算的，有评论样本才会调模型归纳「评论需求」。
            </span>
            <Button size="sm" variant="dark" class="ml-auto h-6 text-[11px]" :disabled="busy" data-copy-generate @click="generateCopy">
              {{ busy ? busyLabel('分析中') : '生成文案分析' }}
            </Button>
          </template>
        </div>

        <!-- 分析中：秒数在跳，同选题拆解 -->
        <div v-if="busy && tab === 'copy'" class="grid gap-1 rounded-lg border border-border bg-secondary/40 px-3 py-2.5" data-copy-progress>
          <p class="text-[11.5px] font-medium text-foreground" role="status">
            正在拆解钩子与结构{{ hasComments ? '，并归纳评论需求' : '' }} · 已用 {{ elapsed }} 秒
          </p>
          <p class="text-[10.5px] leading-relaxed text-muted-foreground">
            {{ hasComments ? '要等模型归纳评论，通常需要十几秒。' : '结构拆解走本地规则，通常几秒就好。' }}
          </p>
        </div>

        <template v-if="copy">
          <p class="text-[11px] leading-relaxed text-muted-foreground">{{ copy.basis_note }}</p>

          <section v-if="copy.hook" class="grid gap-1 rounded-lg border border-border bg-card px-3 py-2.5">
            <p class="text-[10.5px] font-medium uppercase tracking-[0.12em] text-muted-foreground">钩子 · {{ copy.hook.kind }}</p>
            <blockquote class="border-l-2 border-primary/40 pl-2 text-[12px] leading-relaxed text-foreground/85">{{ copy.hook.text }}</blockquote>
          </section>

          <section class="grid gap-1 rounded-lg border border-border bg-card px-3 py-2.5">
            <p class="text-[10.5px] font-medium uppercase tracking-[0.12em] text-muted-foreground">结构节奏</p>
            <p class="text-[11.5px] text-muted-foreground">{{ copy.tempo }}</p>
            <ol class="mt-1 grid gap-1.5">
              <li v-for="s in copy.sections" :key="s.label" class="text-[11.5px] leading-relaxed">
                <strong class="text-foreground">{{ s.label }}</strong> · <span class="text-muted-foreground">{{ s.role }}</span>
                <blockquote class="border-l-2 border-border pl-2 text-[11px] text-foreground/75">{{ truncate(s.quote) }}</blockquote>
              </li>
            </ol>
          </section>

          <section v-if="copy.core" class="grid gap-1 rounded-lg border border-border bg-card px-3 py-2.5">
            <p class="text-[10.5px] font-medium uppercase tracking-[0.12em] text-muted-foreground">价值内核 · {{ copy.core.kind }}</p>
            <blockquote class="border-l-2 border-primary/40 pl-2 text-[12px] leading-relaxed text-foreground/85">{{ truncate(copy.core.text) }}</blockquote>
          </section>

          <section v-if="copy.comments" class="grid gap-1 rounded-lg border border-border bg-card px-3 py-2.5">
            <p class="text-[10.5px] font-medium uppercase tracking-[0.12em] text-muted-foreground">评论需求</p>
            <p class="text-[11.5px] text-muted-foreground">{{ copy.comments.note }}</p>
            <details v-for="(g, i) in copy.comments.groups" :key="`g${i}`" class="mt-1">
              <summary class="cursor-pointer text-[11.5px] text-foreground">{{ g.title }} · {{ g.count }} 条</summary>
              <p class="mt-0.5 text-[11px] text-muted-foreground">{{ g.suggested_content }}</p>
              <blockquote v-for="(e, j) in g.evidence" :key="`e${j}`" class="border-l-2 border-border pl-2 text-[10.5px] text-foreground/70">{{ truncate(e, 80) }}</blockquote>
            </details>
          </section>

          <div class="flex flex-wrap gap-1.5">
            <Button size="sm" class="h-7 text-[11.5px]" data-copy-rewrite @click="emit('rewrite', item)">带入成稿改写 →</Button>
          </div>
        </template>
      </template>

      <!-- ===================== 全文 ===================== -->
      <!--
        提取全文原来弹一个 Dialog，而且只在「转写完成后」才打开（完成前点了没反应），
        用户既不知道要等多久，切走页面后结果也拿不回来。
        现在收进这个常驻抽屉：状态、进度、结果、失败原因都在同一处，
        关掉抽屉再打开还能看到（结果已回写到列表行的 fulltext）。
      -->
      <template v-else-if="tab === 'fulltext'">
        <!-- 转写中：秒数在涨，说明还在跑 -->
        <div v-if="extracting" class="grid gap-2 rounded-lg border border-border bg-secondary/40 px-3 py-2.5" data-fulltext-progress>
          <p class="text-[11.5px] font-medium text-foreground" role="status">
            正在提取口播全文 · 已用 {{ extractElapsed }} 秒
          </p>
          <p class="text-[10.5px] leading-relaxed text-muted-foreground">
            转写在本机进行，一分钟音频约需十几秒；长视频更久，30 分钟未完成会停止。
            可以关掉抽屉去做别的，完成后回到这里就能看到全文。
          </p>
          <div class="h-1 overflow-hidden rounded-full bg-secondary">
            <div class="indeterminate-bar h-full w-1/3 rounded-full bg-primary/60" />
          </div>
        </div>

        <!-- 有全文（含降级交付的文案信息：照样展示，只是徽标口径不同） -->
        <template v-if="hasAnyText">
          <div class="flex flex-wrap items-center gap-2 rounded-lg border border-border bg-background/40 px-2.5 py-2">
            <Badge :tone="hasFulltext ? 'success' : 'muted'">{{ hasFulltext ? '已提取 · 完整口播' : '仅文案信息' }}</Badge>
            <span class="font-mono text-[10.5px] text-muted-foreground">{{ fulltext.length.toLocaleString('zh-CN') }} 字</span>
            <Button size="sm" variant="ghost" class="ml-auto h-6 text-[11px]" :disabled="extracting" @click="emit('extract', item)" data-fulltext-refresh>
              {{ extracting ? '提取中…' : '重新提取' }}
            </Button>
          </div>
          <pre class="max-h-[60vh] overflow-y-auto whitespace-pre-wrap break-words rounded-lg border border-border bg-card px-3 py-2.5 font-sans text-[12.5px] leading-[1.9] text-foreground/90" data-fulltext-body>{{ fulltext }}</pre>
          <div class="flex flex-wrap gap-1.5">
            <Button size="sm" variant="primary" class="h-6 text-[11px]" @click="emit('rewrite', item)">带入成稿改写 →</Button>
            <Button size="sm" class="h-6 text-[11px]" :disabled="extracting" @click="emit('extract', item)">重新提取</Button>
          </div>
        </template>

        <!-- 没有全文：说清楚为什么、点哪里 -->
        <div v-else-if="!extracting" class="grid gap-2 rounded-lg border border-dashed border-border px-3 py-3 text-[11.5px] leading-relaxed text-muted-foreground" data-fulltext-empty>
          <p>这条素材还没有口播全文。</p>
          <p>提取会把视频音轨下载下来在本机转写，通常 1～3 分钟；已有全文的不会重复扣积分。</p>
          <div class="flex flex-wrap gap-1.5">
            <Button size="sm" variant="dark" class="h-6 text-[11px]" @click="emit('extract', item)" data-fulltext-extract>
              提取全文
            </Button>
          </div>
        </div>

        <!-- 失败/超时原因：如实给出，不吞掉 -->
        <p v-if="extractError" class="rounded-lg border border-destructive/40 bg-destructive/[0.06] px-2.5 py-2 text-[11.5px] leading-relaxed text-destructive" data-fulltext-error>
          {{ extractError }}
        </p>
      </template>

      <!-- ===================== 数据 ===================== -->
      <template v-else>
        <!-- 原来卡片里就地展开的那一段整段搬进来（指标、缺哪些、采集时间、口径说明） -->
        <section class="grid gap-2 rounded-lg border border-border bg-card px-3 py-2.5" data-angle-data>
          <p class="text-[10.5px] font-medium uppercase tracking-[0.12em] text-muted-foreground">数据</p>
          <AuthorLine :author="content.author" show-fans class="text-[12px]" />
          <StatsLine :content="content" variant="full" />
          <p class="text-[11px] leading-relaxed text-muted-foreground">平台 {{ platformText }} · 形态 {{ FORM_LABEL[content.form] }}<span v-if="content.image_count"> · {{ content.image_count }} 张图</span></p>
          <CompletenessHint :content="content" :loading="enriching" @enrich="enrich" />
          <p v-if="enrichNote" class="text-[11px] text-amber-600">{{ enrichNote }}</p>
          <p v-if="dataAnalysis?.ratio !== null && dataAnalysis?.ratio !== undefined" class="text-[11px] text-muted-foreground">赞粉比 {{ Number(dataAnalysis.ratio).toFixed(2) }}（点赞 ÷ 粉丝）</p>
          <p class="text-[11px] text-muted-foreground">
            {{ item?.created_at ? `采集于 ${fmtDate(item.created_at)}` : '采集时间未记录' }} · {{ item?.url ? '原作链接已记录' : '原作链接未记录' }}
          </p>
          <p v-if="dataAnalysis?.missing_fields?.length" class="text-[11px] leading-relaxed text-foreground/80">
            未取得：{{ dataAnalysis.missing_fields.map(metricLabel).join('、') }}（平台未回传，不能视为 0）
          </p>
          <p v-if="dataAnalysis?.signals?.length" class="text-[11px] leading-relaxed text-muted-foreground">{{ dataAnalysis.signals.join(' · ') }}</p>
          <p class="text-[10.5px] text-muted-foreground/80">热度仅在同平台内比较。</p>
        </section>
      </template>
    </div>

    <template #footer>
      <Button variant="ghost" size="sm" @click="emit('update:open', false)">关闭</Button>
    </template>
  </SideDrawer>
</template>

<script setup lang="ts">
import { cn } from '~/lib/utils';
import { fmtNum, platformText as catalogPlatformText } from '~/components/media/shared';
import CoverImage from '~/components/platform-content/CoverImage.vue';
import AuthorLine from '~/components/platform-content/AuthorLine.vue';
import StatsLine from '~/components/platform-content/StatsLine.vue';
import CompletenessHint from '~/components/platform-content/CompletenessHint.vue';
import { FORM_LABEL, normalizeContent } from '~/components/platform-content/types';
import { useLibrarySave, type SavedChange } from '~/composables/useLibrarySave';

const { ensureSavedForWrite } = useLibrarySave();

/**
 * 选题操作抽屉。
 *
 * 状态机（PRD §4.4）——一条铁律：**POST 一律显式触发，GET 命中就白看。**
 *   打开 / 切 tab → GET 该 kind 最近一份（angles 按当前 mode 取）
 *     命中 → 渲染记录 + 「生成于 … · 消耗 N 积分 · 第 N 次生成」+「重新生成」
 *     未命中 → 不自动 POST，显示带积分的生成按钮
 *   切 mode → 优先读该 mode 已有记录；没有就显示「这个方式还没有拆解过，点生成」
 *   点「重新生成」→ POST 带 mode/industry，新记录追加，抽屉切到新记录
 *
 * 上一版是卡片里点一下就跑一次模型：回到同一条素材又跑一次，积分被重复扣，
 * 用户还看不到上次的结论。记录优先就是为了解决这两件事。
 */
type ActionKind = 'angles' | 'copy' | 'fulltext' | 'data';

const props = defineProps<{
  open: boolean;
  /** 当前素材（sources 列表行，含 metrics / data_analysis / fulltext） */
  item: any;
  /** 打开时落在哪个 tab；tab 之间可互切 */
  kind: ActionKind;
  workspaceId?: string;
  /** 这条素材是否正在排队/提取全文（「先提取全文」按钮的状态） */
  extracting?: boolean;
  /**
   * 提取开始的时间戳（ms）。提取的轮询现在跑在全局（useExtractJobs），
   * 抽屉自己不知道从什么时候开始跑的，所以由页面把 startedAt 传进来算已用秒数。
   * 不传则退回 0，不会显示成假的「已用 N 秒」。
   */
  extractingSince?: number;
  /** 提取失败/超时的原因；由页面持有，抽屉只负责展示 */
  extractError?: string;
  /** 当前赛道：hotspot 的行业默认值 */
  track?: string;
}>();

const emit = defineEmits<{
  'update:open': [value: boolean];
  /** 按切口进成稿：{ item, topic } */
  write: [payload: { item: any; topic: any }];
  /** 文案分析 → 带入原稿改写 */
  rewrite: [item: any];
  /** 抽屉里点「先提取全文」 */
  extract: [item: any];
  /** 写动作自动加入素材库后通知父列表同步 */
  'saved-change': [change: SavedChange];
}>();

const api = useApi();

const tabs = [
  { key: 'angles', label: '选题拆解' },
  { key: 'copy', label: '文案分析' },
  { key: 'fulltext', label: '全文' },
  { key: 'data', label: '数据' },
];

const ANGLE_MODES = [
  { key: 'viral' as const, label: '爆款衍生' },
  { key: 'hotspot' as const, label: '热点+行业切入' },
];
/** 常用行业 chip：当前赛道之外的候选，可点选也可手填 */
const INDUSTRY_CHIPS = ['教育培训', 'AI 自媒体', '餐饮', '零售电商', '本地生活', '企业服务', '文旅', '房地产'];

const tab = ref<ActionKind>('angles');
const angleMode = ref<'viral' | 'hotspot'>('viral');
const industry = ref('');

/** angles 记录：{ id, payload, created_at, seq, total } */
const angleRecord = ref<any>(null);
/** copy 记录：同形状 */
const copyRecord = ref<any>(null);
const busy = ref(false);

/**
 * 生成已用秒数。
 *
 * 实测一次选题拆解要 39 秒（走真实模型）。这段时间里按钮只写「生成中…」，
 * 用户无法区分「在跑」和「卡死了」，很容易以为坏了去反复点（点也没用，busy 会挡）。
 * 参照站的做法是给一个持续跳动的秒数，我们照做：数字在动就说明还活着。
 */
const elapsed = ref(0);
let elapsedTimer: ReturnType<typeof setInterval> | null = null;
const startClock = () => {
  elapsed.value = 0;
  if (elapsedTimer) clearInterval(elapsedTimer);
  elapsedTimer = setInterval(() => { elapsed.value += 1; }, 1000);
};
const stopClock = () => {
  if (elapsedTimer) { clearInterval(elapsedTimer); elapsedTimer = null; }
};
/** 按钮文案：跑的时候带秒数，让人看得见它在动 */
const busyLabel = (verb = '生成中') => (busy.value ? `${verb} ${elapsed.value}s…` : '');
onBeforeUnmount(stopClock);

/**
 * 提取全文的已用秒数。
 *
 * 与上面的 elapsed 分开算：elapsed 是「本次点生成」的秒表，提取可能在抽屉打开之前
 * 就开始了（切页面回来、或 resume 恢复的任务），那时刻由页面从全局任务里带进来。
 * 用 now 驱动重渲染，页面卸载后不会继续跑（`extracting` 变 false 就停）。
 */
const nowTick = ref(Date.now());
let extractTimer: ReturnType<typeof setInterval> | null = null;
const extractElapsed = computed(() => {
  if (!props.extracting || !props.extractingSince) return 0;
  return Math.max(0, Math.floor((nowTick.value - props.extractingSince) / 1000));
});
watch(
  () => props.extracting,
  (on) => {
    if (on && !extractTimer) extractTimer = setInterval(() => { nowTick.value = Date.now(); }, 1000);
    else if (!on && extractTimer) { clearInterval(extractTimer); extractTimer = null; }
  },
  { immediate: true },
);
onBeforeUnmount(() => { if (extractTimer) clearInterval(extractTimer); });
/**
 * 生成按钮上的积分数字来自后端报价（/billing/quote analysis），不在前端写死：
 * 会员价与模型倍率都会改这个数，写死就会出现「按钮说 5 积分、扣的是 2」。
 * 报价拿不到时显示 5（PRICES.analysis 的默认值），文案不至于变成「· undefined 积分」。
 */
const anglePrice = ref(5);
onMounted(async () => {
  try {
    const q = await api.post('/billing/quote', { kind: 'analysis', params: {} });
    const n = Number(q?.credits);
    if (Number.isFinite(n)) anglePrice.value = n;
  } catch {
    /* 报价失败保留默认值，不阻断生成 */
  }
});

const angles = computed(() => angleRecord.value?.payload ?? null);
const copy = computed(() => copyRecord.value?.payload ?? null);
const analysis = computed(() => angles.value?.analysis ?? {});
const topics = computed<any[]>(() => (Array.isArray(angles.value?.topics) ? angles.value.topics : []));

/**
 * 旧记录兜底（PRD §8 风险 4）：payload 里可能只有 `angles: [{title, borrowed, how, hook, evidence}]`，
 * 没有 analysis / freshness / topics。字段缺失时区块隐藏，旧字段就地映射成新形状，
 * 不让历史记录渲染成一页空白或直接报错。
 */
const normalizeAngles = (payload: any) => {
  if (!payload) return null;
  if (Array.isArray(payload.topics)) return payload;
  const legacy = Array.isArray(payload.angles) ? payload.angles : [];
  return {
    ...payload,
    topics: legacy.map((a: any) => ({
      title: a?.title ?? '',
      angle: a?.borrowed ?? '',
      method: a?.how ?? '',
      treatment: '',
      on_screen: a?.hook ?? '',
      theme: '',
      audience: '',
      contents: [],
      rules: [],
      evidence: a?.evidence ?? '',
      evidence_verified: Boolean(a?.evidence),
      evidence_dropped: false,
    })),
    analysis: {},
  };
};

/* ---------- 素材摘要 ---------- */
const platformText = computed(() => catalogPlatformText(props.item?.platform) || '');
const detailItem = ref<any>(null);
const enriching = ref(false);
const enrichNote = ref('');
const content = computed(() => normalizeContent(detailItem.value ?? props.item));
const loadDetail = async () => {
  const id = wsId();
  if (!id || !props.item?.id) return;
  try {
    detailItem.value = await api.get(`/workspaces/${encodeURIComponent(id)}/sources/${encodeURIComponent(props.item.id)}/detail`);
  } catch { detailItem.value = null; }
};
const enrich = async () => {
  const id = wsId();
  if (!id || !props.item?.id || enriching.value) return;
  enriching.value = true;
  enrichNote.value = '';
  try {
    // 手动重新补采统一 force：绕自动冷却/降级停手（公众号/小红书/抖音等所有平台一致）
    const res = await api.post(`/workspaces/${encodeURIComponent(id)}/sources/${encodeURIComponent(props.item.id)}/enrich`, { force: true });
    detailItem.value = res;
    if (res?.enrich_note) enrichNote.value = res.enrich_note;
  } catch (e: any) {
    enrichNote.value = e?.message ?? '补采失败，稍后再试';
  } finally {
    enriching.value = false;
  }
};

/**
 * 「有没有真正的转写稿」——严格口径，只认完整口播。
 * 后端 has_fulltext 用的就是这套判据（元数据兜底不算），选题拆解依据强弱要用它。
 */
const hasFulltext = computed(() => {
  if (typeof props.item?.has_fulltext === 'boolean') return props.item.has_fulltext;
  const text = String(props.item?.fulltext ?? '').trim();
  return text.length > 40 && !(text.includes('原链接：') && text.length < 2000);
});

/**
 * 「有没有任何可读的文字」——宽松口径，给「全文」tab 用。
 *
 * 不能复用 hasFulltext：降级交付（只取到文案信息、没取到视频直链）时后端存了正文，
 * 但 has_full_text 仍是 false（它不是完整口播稿）。用它当显示条件会导致
 * 「后端明明存了 270 字，抽屉却显示『还没有口播全文』」——实测踩到过。
 * 降级内容照样该给人看，只是要标注它不是完整口播，那是 extractError 的活。
 */
const hasAnyText = computed(() => String(detailItem.value?.fulltext ?? props.item?.fulltext ?? '').trim().length > 0);
/**
 * 有没有评论样本：后端只在有样本时才调模型归纳「评论需求」，没有就纯本地规则。
 * 进度提示据此说清楚「这次要等模型」还是「几秒就好」，免得用户按错误的预期等。
 */
const hasComments = computed(() => Number(props.item?.metrics?.comments ?? props.item?.comments ?? 0) > 0);

const fulltext = computed(() => String(detailItem.value?.fulltext ?? detailItem.value?.body ?? props.item?.fulltext ?? '').trim());
const excerpt = computed(() => {
  const t = fulltext.value;
  return t.length > 220 ? `${t.slice(0, 220)}…` : t;
});
const dataAnalysis = computed(() => props.item?.data_analysis ?? null);
const METRIC_LABEL: Record<string, string> = {
  likes: '点赞', collects: '收藏', comments: '评论', shares: '分享', fans: '粉丝', plays: '播放',
};
const metricLabel = (k: string) => METRIC_LABEL[k] ?? k;

/** 依据分级的中文名：与后端 evidence_level 一一对应 */
const EVIDENCE_LABEL: Record<string, string> = {
  title: '仅标题',
  excerpt: '标题+摘要',
  partial: '正文片段',
  fulltext: '完整正文',
};
const evidenceLabel = computed(() => {
  const lv = String(angles.value?.evidence_level ?? '');
  if (lv) return EVIDENCE_LABEL[lv] ?? '';
  // 旧记录没有 evidence_level：退回 basis（transcript / title_only）
  return angles.value?.basis === 'transcript' ? '完整正文' : angles.value?.basis === 'title_only' ? '仅标题' : '';
});

const freshnessLabel = computed(() => {
  const f = angles.value?.freshness;
  if (!f?.state) return '';
  if (f.state === 'unknown') return '热点时效待核实';
  if (f.state === 'historical') return `历史素材·作为案例参考${f.date ? `（${f.date}）` : ''}`;
  return f.date ? `${f.date} · ${f.window_days ?? 7} 天窗口内` : '';
});

/* ---------- 读取 / 生成 ---------- */

const wsId = () => props.workspaceId || useWorkspace().value?.id || '';

/** 拆解/分析是写动作：未加入先自动加入素材库明示，并通知父列表同步 */
const ensureInLibrary = async () => {
  if (await ensureSavedForWrite({ workspaceId: wsId(), item: props.item })) {
    emit('saved-change', {
      id: String(props.item.id),
      saved: true,
      saved_at: props.item.saved_at ?? null,
      saved_from: props.item.saved_from ?? 'write_action',
    });
  }
};

/** GET 最近一份；mode 可选（angles 才有意义） */
const fetchRecord = async (kind: 'angles' | 'copy', mode?: string) => {
  const id = wsId();
  if (!id || !props.item?.id) return null;
  const q = kind === 'angles' && mode ? `?mode=${encodeURIComponent(mode)}` : '';
  try {
    return await api.get(`/workspaces/${id}/sources/${props.item.id}/analysis/${kind}${q}`);
  } catch {
    // 读取失败按「没有记录」处理：显示生成按钮，不阻断抽屉
    return null;
  }
};

/**
 * 打开抽屉 / 切 mode / 换素材时的统一入口。
 * 只读不写：没有记录就停在「点生成」，绝不在打开时自动扣分。
 */
const loadRecords = async () => {
  if (!props.open || !props.item?.id) return;
  angleRecord.value = null;
  copyRecord.value = null;
  const wantMode = tab.value === 'angles' ? angleMode.value : undefined;
  const [a, c] = await Promise.all([
    // 切 mode 时先读该 mode 的记录；没有再退回最近一份（同 mode 时才用得上）
    fetchRecord('angles', wantMode),
    tab.value === 'copy' ? fetchRecord('copy') : Promise.resolve(null),
  ]);
  angleRecord.value = toAngleRecord(a, wantMode);
  copyRecord.value = c;
};

/** 记录 → 抽屉内的状态：旧结构做兜底映射；mode 对不上的不展示，避免张冠李戴 */
const toAngleRecord = (rec: any, mode?: 'viral' | 'hotspot') => {
  if (!rec) return null;
  const payload = normalizeAngles(rec.payload);
  if (mode && payload?.mode && payload.mode !== mode) return null;
  return { ...rec, payload };
};

const generateAngles = async () => {
  const id = wsId();
  if (!id || !props.item?.id || busy.value) return;
  if (angleMode.value === 'hotspot' && !industry.value.trim()) {
    notify('先填一个行业，再生成热点+行业切入的拆解');
    return;
  }
  busy.value = true;
  startClock();
  try {
    await ensureInLibrary();
    const res = await api.post(`/workspaces/${id}/sources/${props.item.id}/analysis/angles`, {
      mode: angleMode.value,
      industry: angleMode.value === 'hotspot' ? industry.value.trim() : '',
    });
    angleRecord.value = { ...res, payload: normalizeAngles(res?.payload) };
    notify(angles.value?.model_note ? '模型没有返回内容，本次不计费' : `已生成 ${topics.value.length} 条选题`);
  } catch (e: any) {
    notify(e?.message ?? '选题拆解失败');
  } finally {
    busy.value = false;
    stopClock();
  }
};

const generateCopy = async () => {
  const id = wsId();
  if (!id || !props.item?.id || busy.value) return;
  busy.value = true;
  startClock();
  try {
    await ensureInLibrary();
    const res = await api.post(`/workspaces/${id}/sources/${props.item.id}/analysis/copy`, {});
    copyRecord.value = { payload: res, created_at: new Date().toISOString() };
  } catch (e: any) {
    notify(e?.message ?? '文案分析失败');
  } finally {
    busy.value = false;
    stopClock();
  }
};

const canRun = computed(() => angleMode.value !== 'hotspot' || Boolean(industry.value.trim()));

const setTab = (key: string) => {
  tab.value = (key as ActionKind) ?? 'angles';
  // 切 tab 只读记录，不触发生成
  void loadRecords();
};

/** 切 mode：该 mode 有记录就切过去展示，没有就提示「点生成」，不自动跑 */
const pickMode = async (mode: 'viral' | 'hotspot') => {
  if (angleMode.value === mode) return;
  angleMode.value = mode;
  angleRecord.value = null;
  if (mode === 'hotspot' && !industry.value.trim()) industry.value = String(props.track ?? '').trim();
  angleRecord.value = toAngleRecord(await fetchRecord('angles', mode), mode);
};

/* ---------- 打开时初始化 ---------- */

/**
 * 打开 / 换素材 / 换入口都重新取记录——但**已经打开时切 tab 不重置**：
 * 用户从「选题拆解」切到「数据」再切回来，刚生成的那份结果不能被清掉重读。
 * 只在「从关到开」「换了素材」「从卡片重新指定了入口」这三种情况重建。
 */
const resetKey = computed(() => `${props.item?.id ?? ''}|${props.kind}`);
watch(
  () => [props.open, resetKey.value] as const,
  ([open], prev) => {
    if (!open) return;
    const prevReset = prev?.[1];
    const reopened = !prev?.[0];
    if (!reopened && prevReset === resetKey.value) return;
    tab.value = props.kind;
    angleMode.value = 'viral';
    angleRecord.value = null;
    copyRecord.value = null;
    detailItem.value = null;
    void loadDetail();
    void loadRecords();
  },
  { immediate: true },
);

watch(
  () => props.track,
  (t) => {
    if (!industry.value.trim() && t) industry.value = String(t);
  },
  { immediate: true },
);

/* ---------- 底部动作 ---------- */

const writeFrom = (topic: any) => {
  emit('write', { item: props.item, topic });
};

/** 复制选题：把可拍的几项拼成一段，方便粘到别处 */
const copyTopic = async (topic: any) => {
  const lines = [
    topic?.title,
    topic?.angle ? `${angleMode.value === 'hotspot' ? '行业切入点' : '衍生角度'}：${topic.angle}` : '',
    topic?.method ? `具体做法：${topic.method}` : '',
    topic?.treatment ? `主拍法：${topic.treatment}` : '',
    topic?.on_screen ? `镜头里要给观众看什么：${topic.on_screen}` : '',
    topic?.evidence ? `原作依据：${topic.evidence}` : '',
  ].filter(Boolean);
  try {
    await navigator.clipboard.writeText(lines.join('\n'));
    notify('已复制选题');
  } catch {
    notify('复制失败，可手动选中文本');
  }
};

const truncate = (s: any, n = 120) => {
  const t = String(s ?? '');
  return t.length > n ? `${t.slice(0, n)}…` : t;
};
const fmtDate = (v?: string) => {
  if (!v) return '—';
  const d = new Date(v);
  if (Number.isNaN(d.getTime())) return String(v);
  return `${String(d.getMonth() + 1).padStart(2, '0')}/${String(d.getDate()).padStart(2, '0')} ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
};
</script>
