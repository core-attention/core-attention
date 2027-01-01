/**
 * Task-local visual verification harness: injects the real built CLIENT_CSS
 * and reproduces the real settings save bar, tier preview, pill and popover
 * DOM against DSH light/dark host tokens. Not shipped.
 */
import { writeFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { dirname, resolve } from 'node:path'

const here = dirname(fileURLToPath(import.meta.url))
const repo = resolve(here, '../../../..')
const { CLIENT_CSS } = await import(resolve(repo, 'packages/adapter-dsh/dist/client/styles.js'))

const html = `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>Core Attention · 实样式验证</title>
<style>
:root{
  --dsh-font-family-text-default:-apple-system,BlinkMacSystemFont,'Segoe UI','PingFang SC','Hiragino Sans GB','Microsoft YaHei','Helvetica Neue',Helvetica,Arial,sans-serif;
  --dsh-font-family-code-default:'SF Mono','JetBrains Mono','Fira Code',Consolas,'Liberation Mono',Menlo,'PingFang SC','Microsoft YaHei';
  --dsw-shadow-lv1:0 2px 4px 0 rgba(0,0,0,.05);
  --dsw-shadow-lv2:0 4px 12px 0 rgba(0,0,0,.02),0 2px 8px 0 rgba(0,0,0,.04);
  --ds-ease-in-out:cubic-bezier(.4,0,.2,1);
  --ds-transition-duration:.2s;
}
body{
  --dsw-alias-bg-base:rgb(255,255,255);
  --dsw-alias-bg-layer-1:rgb(255,255,255);
  --dsw-alias-bg-module-platform:rgb(245,246,247);
  --dsw-alias-bg-skeleton:rgba(0,0,0,.04);
  --dsw-alias-label-primary:rgb(15,17,21);
  --dsw-alias-label-secondary:rgb(97,102,107);
  --dsw-alias-label-tertiary:rgb(129,133,140);
  --dsw-alias-label-primary-foreground:rgb(255,255,255);
  --dsw-alias-border-l2:rgba(0,0,0,.1);
  --dsw-alias-border-l3:rgba(0,0,0,.12);
  --dsw-alias-border-l4:rgba(0,0,0,.16);
  --dsw-alias-interactive-bg-hover:rgba(38,49,72,.06);
  --dsw-alias-interactive-bg-active:rgba(38,49,72,.1);
  --dsw-alias-state-business-primary:rgb(65,118,230);
  --dsw-alias-state-business-tertiary:rgb(228,237,253);
  --dsw-alias-state-error-primary:rgb(236,19,19);
  --dsw-alias-state-warn-primary:rgb(245,158,11);
  --dsw-alias-state-warn-tertiary:rgb(254,245,231);
  --dsw-alias-state-success-primary:rgb(34,197,94);
  --dsw-alias-button-primary-fill:rgb(15,17,21);
  --dsw-alias-button-primary-hover:rgb(60,60,61);
}
body[data-ds-dark-theme]{
  --dsw-alias-bg-base:rgb(21,21,23);
  --dsw-alias-bg-layer-1:rgb(35,35,36);
  --dsw-alias-bg-module-platform:rgb(44,44,46);
  --dsw-alias-bg-skeleton:rgba(255,255,255,.08);
  --dsw-alias-label-primary:rgb(249,250,251);
  --dsw-alias-label-secondary:rgb(207,211,214);
  --dsw-alias-label-tertiary:rgb(173,178,184);
  --dsw-alias-label-primary-foreground:rgb(15,17,21);
  --dsw-alias-border-l2:rgba(255,255,255,.12);
  --dsw-alias-border-l3:rgba(255,255,255,.16);
  --dsw-alias-border-l4:rgba(255,255,255,.2);
  --dsw-alias-interactive-bg-hover:rgba(255,255,255,.08);
  --dsw-alias-interactive-bg-active:rgba(255,255,255,.14);
  --dsw-alias-state-business-primary:rgb(122,170,255);
  --dsw-alias-state-business-tertiary:rgb(52,65,91);
  --dsw-alias-state-error-primary:rgb(242,90,90);
  --dsw-alias-state-warn-primary:rgb(245,158,11);
  --dsw-alias-state-warn-tertiary:rgb(39,36,31);
  --dsw-alias-state-success-primary:rgb(78,209,126);
  --dsw-alias-button-primary-fill:rgb(249,250,251);
  --dsw-alias-button-primary-hover:rgb(207,211,214);
}
*{box-sizing:border-box}
html,body{margin:0;padding:0}
body{background:var(--dsw-alias-bg-module-platform);color:var(--dsw-alias-label-primary);font-family:var(--dsh-font-family-text-default);font-size:14px;line-height:1.5;-webkit-font-smoothing:antialiased}
.wrap{width:min(1120px,100%);margin:0 auto;padding:24px 22px 32px;display:flex;flex-direction:column;gap:18px}
.card{padding:16px 18px;border:1px solid var(--dsw-alias-border-l2);border-radius:12px;background:var(--dsw-alias-bg-base)}
.card-title{margin:0 0 10px;color:var(--dsw-alias-label-secondary);font-size:11.5px;line-height:16px}
.card-title strong{color:var(--dsw-alias-label-primary);font-weight:500}
.grid{display:grid;grid-template-columns:minmax(0,1fr) 340px;gap:20px;align-items:start}
@media (max-width:760px){.grid{grid-template-columns:1fr}.wrap{padding:16px 14px}}
.host-composer{padding:10px 14px;border:1px solid var(--dsw-alias-border-l2);border-radius:14px;background:var(--dsw-alias-bg-base)}
.host-input{padding:8px 2px 14px;color:var(--dsw-alias-label-tertiary);font-size:13px;line-height:20px}
.host-dock{display:flex;align-items:center;flex-wrap:wrap;gap:6px 12px}
.host-meta{display:inline-flex;align-items:center;gap:5px;color:var(--dsw-alias-label-secondary);font-size:11px;line-height:16px;white-space:nowrap}
.ca-status-popover{position:static !important;visibility:visible !important}
.switch-row{display:flex;align-items:center;justify-content:space-between;gap:16px;padding:9px 0}
.switch-label{font-size:14px;line-height:22px}
.switch-desc{display:block;margin-top:1px;color:var(--dsw-alias-label-secondary);font-size:12.5px;line-height:1.5}
</style>
<style>${CLIENT_CSS}</style>
</head>
<body>
<div class="wrap">
  <div class="card">
    <p class="card-title"><strong>实样式验证</strong> · 注入构建产物 CLIENT_CSS</p>
    <div class="ca-root">
      <div class="ca-window-preview">
        <div class="ca-window-preview-head">
          <span class="ca-window-preview-title">窗口分配预览</span>
          <span class="ca-window-preview-cap ca-tabular">总上限 172K · 172,032 tokens</span>
        </div>
        <div class="ca-window-bar">
          <span class="ca-window-seg core" style="width:9.3%"></span>
          <span class="ca-window-seg heavy" style="width:18.6%"></span>
          <span class="ca-window-seg mid" style="width:9.3%"></span>
          <span class="ca-window-seg work" style="width:61.6%"></span>
        </div>
        <div class="ca-window-legend">
          <span class="ca-legend-item"><span class="ca-legend-dot core"></span><span>Core Memory 16K</span></span>
          <span class="ca-legend-item"><span class="ca-legend-dot heavy"></span><span>HEAVY 32K</span></span>
          <span class="ca-legend-item"><span class="ca-legend-dot mid"></span><span>MID 16K</span></span>
          <span class="ca-legend-item"><span class="ca-legend-dot work"></span><span>Work 106K</span></span>
        </div>
      </div>
      <div class="ca-row">
        <div class="ca-row-text">
          <span class="ca-row-label">本地折叠</span>
          <span class="ca-row-desc">开关滑块居中检查</span>
        </div>
        <div class="ca-row-control">
          <label class="ca-switch"><input type="checkbox" role="switch" checked /><span class="ca-track"></span></label>
        </div>
      </div>
      <div style="display:flex;align-items:center;gap:8px;justify-content:space-between">
        <span class="ca-tag ca-tag-warn">自定义窗口</span>
        <button type="button" class="ca-link-btn">恢复预设值</button>
      </div>
      <div class="ca-save-bar">
        <div class="ca-save-status">
          <svg width="14" height="14" viewBox="0 0 14 14" aria-hidden="true"><circle cx="7" cy="7" r="2.2" fill="currentColor" /></svg>
          <span>有未保存的更改</span>
        </div>
        <div class="ca-save-actions">
          <button type="button" class="ca-btn ca-btn-ghost">还原</button>
          <button type="button" class="ca-btn ca-btn-primary">保存更改</button>
        </div>
      </div>
    </div>
  </div>

  <div class="grid">
    <div class="card">
      <p class="card-title"><strong>底栏胶囊</strong> · 24px / 11.5px</p>
      <div class="host-composer">
        <div class="host-input">发消息或创建任务，/ 调用指令，@ 文件或对话</div>
        <div class="host-dock">
          <span class="host-meta">2 轮 2 步 · 203 tok/s</span>
          <span class="host-meta">31.4K tok · 缓存命中 50%</span>
          <span class="ca-pill-root">
            <button type="button" class="ca-status-pill">
              <span class="ca-pill-minibar">
                <span class="ca-pill-seg is-core" style="width:1%"></span>
                <span class="ca-pill-seg is-light" style="width:.1%"></span>
                <span class="ca-pill-seg is-work" style="width:2.1%"></span>
              </span>
              <span class="ca-pill-values ca-tabular">
                <span class="ca-pill-number">7K / 245K</span>
                <span class="ca-pill-sep">·</span>
                <span class="ca-pill-rate">49.7%</span>
              </span>
            </button>
          </span>
          <span class="host-meta">2%</span>
        </div>
      </div>
    </div>

    <div class="ca-pill-root">
      <div class="ca-status-popover">
        <div class="ca-pop-head">
          <div class="ca-pop-heading">
            <div class="ca-pop-eyebrow">Core Attention</div>
            <div class="ca-pop-title-row"><h2 class="ca-pop-title">当前会话</h2></div>
          </div>
          <button type="button" class="ca-pop-icon-btn" aria-label="关闭浮层">
            <svg width="14" height="14" viewBox="0 0 14 14" aria-hidden="true"><path d="m3.5 3.5 7 7m0-7-7 7" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"/></svg>
          </button>
        </div>
        <div class="ca-pop-body">
          <div class="ca-pop-usage-head">
            <span class="ca-pop-usage-label">窗口用量</span>
            <span class="ca-pop-usage-value ca-tabular">7,398 / 245,760 <span class="ca-pop-usage-unit">tokens</span></span>
          </div>
          <div class="ca-pop-bar">
            <span class="ca-pop-seg is-core" style="width:27%"></span>
            <span class="ca-pop-seg is-light" style="width:3%"></span>
            <span class="ca-pop-seg is-work" style="width:70%"></span>
          </div>
          <ul class="ca-pop-legend">
            <li class="ca-pop-legend-item"><span class="ca-legend-dot is-core"></span><span>Core Memory</span><span class="ca-tabular">2K</span></li>
            <li class="ca-pop-legend-item"><span class="ca-legend-dot is-light"></span><span>LIGHT</span><span class="ca-tabular">197</span></li>
            <li class="ca-pop-legend-item"><span class="ca-legend-dot is-work"></span><span>Work</span><span class="ca-tabular">5K</span></li>
          </ul>
          <div class="ca-pop-metrics">
            <div class="ca-pop-metric">
              <span class="ca-pop-metric-label-row">
                <span class="ca-pop-metric-label">缓存命中率</span>
                <span class="ca-pop-metric-count ca-tabular">2 次请求</span>
              </span>
              <span class="ca-pop-metric-value ca-tabular">49.7%</span>
              <span class="ca-pop-metric-sub ca-tabular">15,488 / 31,174 tokens</span>
            </div>
            <div class="ca-pop-metric">
              <span class="ca-pop-metric-label">本会话压缩</span>
              <span class="ca-pop-metric-value">拒绝 3</span>
              <span class="ca-pop-metric-sub">主要拒绝原因：under-budget (3)</span>
            </div>
          </div>
          <section class="ca-pop-core">
            <div class="ca-pop-core-head"><span>Core Memory 只读预览</span></div>
            <p class="ca-pop-core-empty">尚未写入 Core Memory</p>
          </section>
        </div>
        <div class="ca-pop-footer-wrap">
          <div class="ca-pop-controls">
            <button type="button" class="ca-btn ca-btn-secondary ca-btn-sm ca-pop-freeze">暂停压缩</button>
            <label class="ca-pop-preset">
              <span class="ca-field-label">临时预设</span>
              <span class="ca-pop-select-wrap">
                <select class="ca-pop-select"><option>跟随全局（超长）</option></select>
              </span>
            </label>
          </div>
          <div class="ca-pop-note">临时预设与暂停仅作用于当前会话，不修改全局设置。</div>
          <div class="ca-pop-footer">
            <button type="button" class="ca-pop-link">打开 Core Attention 设置</button>
            <span class="ca-pop-version">v0.2.3</span>
          </div>
        </div>
      </div>
    </div>
  </div>
</div>
<script>
const p = new URLSearchParams(location.search);
if (p.get('state') === 'dark') document.body.setAttribute('data-ds-dark-theme', '');
</script>
</body>
</html>`

writeFileSync(resolve(here, 'verify.html'), html)
console.log('wrote', resolve(here, 'verify.html'))
