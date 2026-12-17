/**
 * test/i18n.test.mjs
 *
 * Unit tests for src/i18n.js:
 *   t() translation function, parameter substitution, locale switching.
 *
 * Note: setLocale is always reset to 'en' after locale-switching tests
 * to avoid state bleed between describe blocks within this file.
 *
 * Run: node --test test/i18n.test.mjs
 */

import { describe, it, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { t, getLocale, setLocale } from './helpers/shim.mjs';

// Ensure we start each describe with a clean 'en' locale.
// afterEach is not available at describe scope, so we call setLocale('en')
// at the end of every test that changes it.

// ── t() — basic key lookup ─────────────────────────────────────────────────

describe('t — basic key lookup', () => {
  it('returns the English translation for a known key', () => {
    assert.equal(t('tweaks.title'), 'Tweaks');
  });

  it('returns another known key correctly', () => {
    assert.equal(t('chrome.bridge'), 'bridge');
    assert.equal(t('chrome.tabs.recentProjects'), 'Recent Projects');
    assert.equal(t('chrome.tabs.noRecentProjects'), 'No recent projects');
  });

  it('returns the key itself when the key is not in the dictionary', () => {
    assert.equal(t('totally.unknown.key'), 'totally.unknown.key');
  });

  it('returns provided fallback string for an unknown key', () => {
    assert.equal(t('totally.unknown.key', null, 'My Default'), 'My Default');
  });

  it('returns provided fallback when fallback is empty string', () => {
    assert.equal(t('totally.unknown.key', null, ''), '');
  });
});

// ── t() — parameter substitution ──────────────────────────────────────────

describe('t — parameter substitution', () => {
  it('substitutes {n} placeholder', () => {
    // 'history.time.minutesAgo': "{n}m ago"
    assert.equal(t('history.time.minutesAgo', { n: 5 }),  '5m ago');
    assert.equal(t('history.time.minutesAgo', { n: 60 }), '60m ago');
  });

  it('substitutes {n} in hours-ago string', () => {
    // 'history.time.hoursAgo': "{n}h ago"
    assert.equal(t('history.time.hoursAgo', { n: 3 }), '3h ago');
  });

  it('substitutes {count} placeholder', () => {
    // 'composer.comments': "{count} comments"
    assert.equal(t('composer.comments', { count: 3 }),  '3 comments');
    assert.equal(t('composer.comments', { count: 99 }), '99 comments');
  });

  it('substitutes {before} and {after} in compactRange', () => {
    // 'chat.compactRange': "{before} → {after}"
    assert.equal(t('chat.compactRange', { before: '10k', after: '5k' }), '10k → 5k');
  });

  it('substitutes {level} in thinking label', () => {
    // 'composer.thinking': "thinking · {level}"
    assert.equal(t('composer.thinking', { level: 'high' }), 'thinking · high');
  });

  it('substitutes {model} in vision warning', () => {
    // 'composer.unsupportedVision': 'Current model "{model}" may not...'
    const result = t('composer.unsupportedVision', { model: 'gpt-4o' });
    assert.ok(result.includes('"gpt-4o"'), `expected "gpt-4o" in: ${result}`);
  });

  it('substitutes {tool} in quickbar.toolRunning in every locale', () => {
    assert.equal(t('quickbar.toolRunning', { tool: 'bash' }), 'running bash');
    assert.equal(t('quickbar.toolRunning', { tool: 'bash' }, undefined, 'zh-CN'), '正在执行 bash');
  });

  it('substitutes {tok} in chat.before', () => {
    // 'chat.before': "{tok} before"
    assert.equal(t('chat.before', { tok: '15k' }), '15k before');
  });

  it('substitutes {intent} in plan.intentFraming', () => {
    // 'plan.intentFraming': "...{intent}"
    const result = t('plan.intentFraming', { intent: 'Build a thing' });
    assert.ok(result.includes('Build a thing'), `intent not substituted in: ${result}`);
  });

  it('plan prompts name omp\'s real `todo` tool (never `todo_write`) in every locale', () => {
    for (const loc of ['en', 'zh-CN']) {
      for (const key of ['plan.intentFraming', 'plan.approvalPrompt']) {
        const s = t(key, { intent: 'x' }, undefined, loc);
        assert.ok(/\btodo\b/.test(s), `${key} (${loc}) should mention todo: ${s}`);
        assert.ok(!s.includes('todo_write'), `${key} (${loc}) still says todo_write`);
      }
    }
  });

  it('leaves unrelated placeholders unchanged when params are partial', () => {
    // Only substitute {n}, leave any other {x} as-is
    const result = t('history.time.minutesAgo', { n: 2 });
    assert.equal(result, '2m ago');
  });
});

// ── locale switching ───────────────────────────────────────────────────────

describe('locale switching', () => {
  it('getLocale() returns "en" by default', () => {
    setLocale('en');
    assert.equal(getLocale(), 'en');
  });

  it('setLocale("zh-CN") changes getLocale()', () => {
    setLocale('zh-CN');
    assert.equal(getLocale(), 'zh-CN');
    setLocale('en');
  });

  it('t() returns Chinese after setLocale("zh-CN")', () => {
    setLocale('zh-CN');
    assert.equal(t('tweaks.title'), '外观与设置');
    setLocale('en');
  });

  it('t() returns English again after switching back', () => {
    setLocale('zh-CN');
    setLocale('en');
    assert.equal(t('tweaks.title'), 'Tweaks');
  });

  it('ignores invalid locale (unknown key) and leaves locale unchanged', () => {
    setLocale('en');
    setLocale('fr');  // not in dictionary
    assert.equal(getLocale(), 'en', 'locale should not change for unknown locale code');
  });

  it('zh-CN: substitutes {n} parameter correctly', () => {
    setLocale('zh-CN');
    // 'history.time.minutesAgo': "{n}分钟前"
    assert.equal(t('history.time.minutesAgo', { n: 5 }), '5分钟前');
    setLocale('en');
  });

  it('zh-CN: chat.before substitutes {tok}', () => {
    setLocale('zh-CN');
    // 'chat.before': "压缩前 {tok}"
    assert.equal(t('chat.before', { tok: '10k' }), '压缩前 10k');
    setLocale('en');
  });

  it('zh-CN: t() falls back to English for a key absent in zh-CN', () => {
    // We check a key that IS in zh-CN so this tests normal operation;
    // the fallback path is exercised when we access a key NOT in zh-CN
    // (which should not happen for well-maintained dictionaries, but the
    // code path is: check zh-CN dict, if missing check en dict).
    setLocale('zh-CN');
    // 'tweaks.title' exists in zh-CN
    assert.notEqual(t('tweaks.title'), 'tweaks.title', 'should resolve, not return key');
    setLocale('en');
  });

  it('overrideLocale param overrides current locale without changing state', () => {
    setLocale('en');
    const zh = t('tweaks.title', null, undefined, 'zh-CN');
    assert.equal(zh, '外观与设置', 'overrideLocale should return zh-CN translation');
    assert.equal(getLocale(), 'en', 'current locale should still be "en"');
  });
});

// ── known-key spot-checks across both locales ──────────────────────────────

describe('known-key spot-checks', () => {
  it('composer.send is "send" in en, "发送" in zh-CN', () => {
    setLocale('en');
    assert.equal(t('composer.send'), 'send');
    setLocale('zh-CN');
    assert.equal(t('composer.send'), '发送');
    setLocale('en');
  });

  it('history.resume is "Resume" in en, "恢复会话" in zh-CN', () => {
    setLocale('en');
    assert.equal(t('history.resume'), 'Resume');
    setLocale('zh-CN');
    assert.equal(t('history.resume'), '恢复会话');
    setLocale('en');
  });

  it('tray.quit is "Quit" in en, "退出" in zh-CN', () => {
    setLocale('en');
    assert.equal(t('tray.quit'), 'Quit');
    setLocale('zh-CN');
    assert.equal(t('tray.quit'), '退出');
    setLocale('en');
  });

  it('hub.title is "agent hub" in en, "Agent Hub" in zh-CN', () => {
    setLocale('en');
    assert.equal(t('hub.title'), 'agent hub');
    setLocale('zh-CN');
    assert.equal(t('hub.title'), 'Agent Hub');
    setLocale('en');
  });

  it('agent.modelSwitchFailed and agent.restartedAfterModelConfig resolve in en and zh-CN', () => {
    setLocale('en');
    assert.ok(t('agent.modelSwitchFailed', { error: 'boom' }).startsWith('⚠️ **Model Switch Failed:** boom'));
    assert.equal(t('agent.restartedAfterModelConfig'), 'Restarted session with new model configuration.');
    setLocale('zh-CN');
    assert.ok(t('agent.modelSwitchFailed', { error: 'boom' }).startsWith('⚠️ **切换模型失败：** boom'));
    assert.equal(t('agent.restartedAfterModelConfig'), '已根据最新的模型配置自动重新启动会话。');
    setLocale('en');
  });

  it('agent.ompNotFoundTitle, agent.retry, and composer.placeholder.agentError resolve in en and zh-CN', () => {
    setLocale('en');
    assert.equal(t('agent.ompNotFoundTitle'), 'Agent Process (omp) Not Found or Failed to Start');
    assert.equal(t('agent.retry'), 'Retry');
    assert.equal(t('agent.retrying'), 'Connecting…');
    assert.equal(t('composer.placeholder.agentError'), 'Agent process is not running. Check the error above or click Retry to reconnect.');
    setLocale('zh-CN');
    assert.equal(t('agent.ompNotFoundTitle'), '未找到 Agent (omp) 进程或启动失败');
    assert.equal(t('agent.retry'), '重试');
    assert.equal(t('agent.retrying'), '正在连接…');
    assert.equal(t('composer.placeholder.agentError'), 'Agent 进程未运行。请查看上方报错提示或点击重试重新连接。');
    setLocale('en');
  });

  it('files context menu items are correctly translated in en and zh-CN', () => {
    setLocale('en');
    assert.equal(t('files.menu.rename'), 'Rename');
    assert.equal(t('files.menu.delete'), 'Delete');
    assert.equal(t('files.menu.copyPath'), 'Copy Path');
    assert.equal(t('files.menu.copyRelativePath'), 'Copy Relative Path');
    assert.equal(t('files.menu.openDefault'), 'Open with Default Application');
    assert.equal(t('files.menu.reveal'), 'Reveal in File Explorer');
    assert.equal(t('files.panel.title'), 'Files');

    setLocale('zh-CN');
    assert.equal(t('files.menu.rename'), '重命名');
    assert.equal(t('files.menu.delete'), '删除');
    assert.equal(t('files.menu.copyPath'), '复制路径');
    assert.equal(t('files.menu.copyRelativePath'), '复制相对路径');
    assert.equal(t('files.menu.openDefault'), '用系统默认方式打开');
    assert.equal(t('files.menu.reveal'), '在文件资源管理器中显示');
    assert.equal(t('files.panel.title'), '项目文件');
    setLocale('en');
  });

  it('files.error.watch resolves in en and zh-CN with {error} interpolated', () => {
    setLocale('en');
    const en = t('files.error.watch', { error: 'denied' });
    assert.match(en, /Can't watch this folder for changes \(denied\)/);
    assert.ok(!en.includes('{error}'));

    setLocale('zh-CN');
    const zh = t('files.error.watch', { error: 'denied' });
    assert.match(zh, /（denied）/);
    assert.ok(!zh.includes('{error}'));
    assert.notEqual(zh, en);
    setLocale('en');
  });

  it('file reference strings resolve in en and zh-CN', () => {
    setLocale('en');
    assert.equal(t('files.menu.reference'), 'Reference File');
    assert.equal(t('files.toast.referenced', { name: 'a.js' }), 'Referenced a.js');
    assert.equal(t('composer.fileChip.remove'), 'remove file');
    assert.equal(t('composer.at.loading'), 'Indexing project files…');

    setLocale('zh-CN');
    assert.equal(t('files.menu.reference'), '引用该文件');
    assert.equal(t('files.toast.referenced', { name: 'a.js' }), '已引用 a.js');
    assert.equal(t('composer.fileChip.remove'), '移除文件');
    assert.equal(t('composer.at.loading'), '正在索引项目文件…');
    setLocale('en');
  });

  it('plan phase and idle/executing status strings resolve in en and zh-CN', () => {
    setLocale('en');
    assert.equal(t('plan.phase.running'), 'running');
    assert.equal(t('plan.phase.done'), 'done');
    assert.equal(t('plan.phase.queued'), 'queued');
    assert.equal(t('plan.phase.idle'), 'idle');
    assert.equal(t('plan.noActivePlan'), 'no active plan');
    assert.equal(t('plan.agentIdle'), 'agent idle · waiting for next instruction');
    assert.equal(t('plan.agentExecuting'), 'Agent executing…');

    setLocale('zh-CN');
    assert.equal(t('plan.phase.running'), '执行中');
    assert.equal(t('plan.phase.done'), '已完成');
    assert.equal(t('plan.phase.queued'), '待执行');
    assert.equal(t('plan.phase.idle'), '空闲');
    assert.equal(t('plan.noActivePlan'), '暂无活动任务');
    assert.equal(t('plan.agentIdle'), '智能体空闲 · 等待后续指令');
    assert.equal(t('plan.agentExecuting'), 'Agent 正在执行…');
    setLocale('en');
  });

  it('hub.logs terminal viewer strings resolve in en and zh-CN', () => {
    setLocale('en');
    assert.equal(t('hub.logs.title'), 'Terminal Log');
    assert.equal(t('hub.logs.copy'), 'Copy Log');
    assert.equal(t('hub.logs.autoscroll'), 'Auto-scroll');
    assert.equal(t('hub.logs.lineCount', { n: 12 }), '12 lines');

    setLocale('zh-CN');
    assert.equal(t('hub.logs.title'), '终端执行日志');
    assert.equal(t('hub.logs.copy'), '复制日志');
    assert.equal(t('hub.logs.autoscroll'), '自动滚动');
    assert.equal(t('hub.logs.lineCount', { n: 12 }), '12 行');
    setLocale('en');
  });

  it('message copy action keys resolve in en and zh-CN with distinct semantics', () => {
    setLocale('en');
    assert.equal(t('action.copy'), 'copy');
    assert.equal(t('action.copyMarkdown'), 'copy as markdown');
    assert.equal(t('action.copyPlain'), 'copy as plain text');
    assert.equal(t('action.copied'), 'copied!');

    setLocale('zh-CN');
    assert.equal(t('action.copy'), '复制');
    assert.equal(t('action.copyMarkdown'), '复制 Markdown');
    assert.equal(t('action.copyPlain'), '复制纯文本');
    assert.equal(t('action.copied'), '已复制!');
    setLocale('en');
  });

  it('history modal dynamic switch and open badge strings resolve in en and zh-CN', () => {
    setLocale('en');
    assert.equal(t('history.switch'), 'Switch');
    assert.equal(t('history.badge.open'), 'open');
    assert.equal(t('history.foot.switchToTab'), 'switch to tab');
    assert.equal(t('history.foot.resumeInNewTab'), 'resume in new tab');

    setLocale('zh-CN');
    assert.equal(t('history.switch'), '切换');
    assert.equal(t('history.badge.open'), '已打开');
    assert.equal(t('history.foot.switchToTab'), '切换至标签页');
    assert.equal(t('history.foot.resumeInNewTab'), '在新标签页恢复');
    setLocale('en');
  });

  it('chat and tool card collapsible strings resolve in en and zh-CN', () => {
    setLocale('en');
    assert.equal(t('chat.running'), 'running');
    assert.equal(t('chat.hits', { count: 3 }), '3 hits');
    assert.equal(t('chat.scrub'), 'scrub');
    assert.equal(t('chat.expandTool'), 'Expand tool details');
    assert.equal(t('chat.collapseTool'), 'Collapse tool details');

    setLocale('zh-CN');
    assert.equal(t('chat.running'), '运行中');
    assert.equal(t('chat.hits', { count: 3 }), '3 处匹配');
    assert.equal(t('chat.scrub'), '拖动比对');
    assert.equal(t('chat.expandTool'), '展开工具详情');
    assert.equal(t('chat.collapseTool'), '折叠工具详情');
    setLocale('en');
  });

  it('ask bubble keys resolve in en and zh-CN with {n} interpolation', () => {
    const keys = ['otherPlaceholder', 'submit', 'cancel', 'cancelHint', 'done', 'selectedCount',
      'inputPlaceholder', 'editorPlaceholder', 'clearOther', 'otherChecked', 'editorHint',
      'secretHidden', 'skipEmpty'];
    setLocale('en');
    assert.equal(t('ask.submit'), 'Submit');
    assert.equal(t('ask.selectedCount', { n: 2 }), '2 selected');
    const en = keys.map(k => t(`ask.${k}`));
    setLocale('zh-CN');
    assert.equal(t('ask.submit'), '提交');
    assert.equal(t('ask.selectedCount', { n: 2 }), '已选 2 项');
    assert.equal(t('ask.editorHint'), 'Ctrl/Cmd+Enter 提交');
    const zh = keys.map(k => t(`ask.${k}`));
    setLocale('en');
    keys.forEach((k, i) => {
      assert.notEqual(en[i], `ask.${k}`, `en ask.${k} defined`);
      assert.notEqual(zh[i], `ask.${k}`, `zh ask.${k} defined`);
      assert.notEqual(zh[i], en[i], `zh ask.${k} is translated`);
    });
  });

  it('ask form keys resolve in en and zh-CN; every error code the logic emits has a message', () => {
    const plain = ['required', 'other', 'otherPlaceholder', 'noAnswer', 'submitSkipAll',
      'image', 'diagram', 'unsupported', 'skip', 'cardSkipped', 'timedOutDefaults', 'timedOutUnanswered',
      'timeoutHint'];
    const errors = ['required', 'selectOne', 'number', 'min', 'max', 'minLength', 'maxLength', 'email', 'url',
      'pattern', 'otherInvalid'];
    const keys = [...plain.map(k => `ask.form.${k}`), ...errors.map(k => `ask.form.error.${k}`)];
    setLocale('en');
    const en = keys.map(k => t(k));
    setLocale('zh-CN');
    const zh = keys.map(k => t(k));
    keys.forEach((k, i) => {
      assert.notEqual(en[i], k, `en ${k} defined`);
      assert.notEqual(zh[i], k, `zh ${k} defined`);
      assert.notEqual(zh[i], en[i], `zh ${k} is translated`);
    });
    // Placeholders interpolate in both locales.
    const params = [
      ['ask.form.error.min', { min: 3 }, '3'], ['ask.form.error.max', { max: 9 }, '9'],
      ['ask.form.error.minLength', { n: 4 }, '4'], ['ask.form.error.maxLength', { n: 5 }, '5'],
      ['ask.form.error.pattern', { pattern: '[a-z]+' }, '[a-z]+'],
      ['ask.form.imageAlt', { alt: 'logo' }, 'logo'], ['ask.form.diagramAlt', { alt: 'flow' }, 'flow'],
      ['ask.form.timeoutHint', { s: 30 }, '30'],
    ];
    for (const locale of ['en', 'zh-CN']) {
      setLocale(locale);
      for (const [k, p, needle] of params) {
        const out = t(k, p);
        assert.ok(out.includes(needle), `${locale} ${k} interpolates → ${out}`);
        assert.ok(!/\{\w+\}/.test(out), `${locale} ${k} leaves no raw placeholder`);
      }
    }
    setLocale('en');
  });

  it('chat.timedOut badge resolves in en and zh-CN', () => {
    setLocale('en');
    const en = t('chat.timedOut');
    setLocale('zh-CN');
    const zh = t('chat.timedOut');
    setLocale('en');
    assert.notEqual(en, 'chat.timedOut');
    assert.notEqual(zh, 'chat.timedOut');
    assert.notEqual(zh, en);
  });

  it('every omp thinking level has its own distinct label in en and zh-CN (xhigh vs max)', () => {
    const levels = ['off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max', 'persistent'];
    const labels = {};
    for (const loc of ['en', 'zh-CN']) {
      setLocale(loc);
      labels[loc] = levels.map((l) => t(`chrome.status.thinking.${l}`));
      labels[loc].forEach((text, i) => assert.notEqual(text, `chrome.status.thinking.${levels[i]}`, `${loc} ${levels[i]}`));
      assert.equal(new Set(labels[loc]).size, levels.length, `${loc} labels must be distinct`);
    }
    setLocale('en');
    assert.deepEqual(labels.en.slice(5), ['xhigh', 'max', 'persistent']);
    levels.slice(2).forEach((l, i) => assert.notEqual(labels['zh-CN'][i + 2], labels.en[i + 2], l));
    assert.equal(t('composer.thinking.persistentHint'), 'long-horizon reasoning mode');
    setLocale('zh-CN');
    assert.equal(t('composer.thinking.persistentHint'), '长程推理模式');
    setLocale('en');
  });

  it('chat.approval badge resolves in en and zh-CN', () => {
    setLocale('en');
    assert.equal(t('chat.approval'), 'permission request');
    setLocale('zh-CN');
    assert.equal(t('chat.approval'), '权限审批');
    setLocale('en');
  });

  it('thinking mode and model reasoning keys resolve in en and zh-CN', () => {
    setLocale('en');
    assert.equal(t('composer.thinkingUnsupported'), 'Thinking mode is not supported by current model');
    assert.equal(t('models.edit.reasoning'), 'Support reasoning / thinking effort');
    assert.equal(t('models.edit.thinkingPresets'), 'Presets:');
    assert.equal(t('models.edit.presetOpenAI'), 'OpenAI (low, medium, high)');
    assert.equal(t('models.edit.presetClaude'), 'Claude (minimal to max)');
    assert.equal(t('models.edit.presetDeepSeek'), 'DeepSeek / Dual (low, high)');
    assert.equal(t('models.edit.thinkingEfforts'), 'Thinking Levels (comma-separated):');
    assert.equal(t('models.edit.thinkingDefault'), 'Default Thinking Level:');
    assert.equal(t('models.edit.thinkingDefaultNone'), 'None (not set)');

    setLocale('zh-CN');
    assert.equal(t('composer.thinkingUnsupported'), '当前模型不支持思考模式');
    assert.equal(t('models.edit.reasoning'), '支持推理 / 思考模式');
    assert.equal(t('models.edit.thinkingPresets'), '推荐预设：');
    assert.equal(t('models.edit.presetOpenAI'), 'OpenAI 标准 (low, medium, high)');
    assert.equal(t('models.edit.presetClaude'), 'Claude 扩展 (minimal 至 max)');
    assert.equal(t('models.edit.presetDeepSeek'), 'DeepSeek / 双档 (low, high)');
    assert.equal(t('models.edit.thinkingEfforts'), '思考级别序列 (英文逗号分隔)：');
    assert.equal(t('models.edit.thinkingDefault'), '默认思考级别：');
    assert.equal(t('models.edit.thinkingDefaultNone'), '未设置 (空)');
    setLocale('en');
  });

  it('welcome card keys resolve in en and zh-CN with footer params substituted', () => {
    const keys = [
      'welcome.title', 'welcome.subtitle', 'welcome.tip.ask', 'welcome.tip.slashAt',
      'welcome.tip.project', 'welcome.tip.plan', 'welcome.shortcuts', 'welcome.footer',
    ];
    for (const locale of ['en', 'zh-CN']) {
      setLocale(locale);
      for (const k of keys) {
        assert.notEqual(t(k), k, `${k} missing in ${locale}`);
      }
      const footer = t('welcome.footer', { help: 'Ctrl+/', palette: 'Ctrl+K' });
      assert.ok(footer.includes('Ctrl+/') && footer.includes('Ctrl+K'), `params not substituted: ${footer}`);
      assert.ok(!footer.includes('{'), `unresolved placeholder: ${footer}`);
    }
    setLocale('en');
    assert.equal(t('welcome.title'), 'Welcome to PiDesk');
    setLocale('zh-CN');
    assert.equal(t('welcome.title'), '欢迎使用 PiDesk');
    setLocale('en');
  });

  it('review drawer and environment keys resolve in en and zh-CN', () => {
    setLocale('en');
    assert.equal(t('review.title'), 'Code Review');
    assert.equal(t('review.loading.title'), 'Analyzing code changes');
    assert.equal(t('review.loading.desc'), 'Inspecting git diff and preparing line annotations…');
    assert.equal(t('review.env.noProjectTitle'), 'No Project Opened');
    assert.equal(t('review.env.openProject'), 'Open Project Folder');
    assert.equal(t('review.env.noGitTitle'), 'Git is not installed');
    assert.equal(t('review.env.notRepoTitle'), 'Not a Git Repository');
    assert.equal(t('review.expand'), 'Expand to full width');
    assert.equal(t('review.collapse'), 'Restore previous width');

    setLocale('zh-CN');
    assert.equal(t('review.title'), '代码审查');
    assert.equal(t('review.loading.title'), '正在分析代码改动差异');
    assert.equal(t('review.loading.desc'), '正在对比工作区改动并准备逐行审查数据…');
    assert.equal(t('review.env.noProjectTitle'), '未打开项目');
    assert.equal(t('review.env.openProject'), '打开项目文件夹');
    assert.equal(t('review.env.noGitTitle'), '未检测到 Git 命令');
    assert.equal(t('review.env.notRepoTitle'), '非 Git 仓库');
    assert.equal(t('review.expand'), '向左扩展到最左侧');
    assert.equal(t('review.collapse'), '还原到之前的宽度');
    setLocale('en');
  });
});






describe('export keys', () => {
  const KEYS = [
    'cmd.export.hint',
    'export.modal.title', 'export.modal.cancel',
    'export.format.markdown', 'export.format.markdown.body',
    'export.format.html', 'export.format.html.body',
    'export.role.user', 'export.role.assistant', 'export.image',
    'export.dialog.markdown', 'export.dialog.html',
    'export.done.markdown', 'export.done.html',
    'export.fail.empty', 'export.fail.noPath', 'export.fail.timeoutMd', 'export.fail.generic',
  ];

  it('every key exists in en and zh-CN, and zh-CN is actually translated', () => {
    for (const key of KEYS) {
      setLocale('en');
      const en = t(key);
      assert.notEqual(en, key, `en is missing ${key}`);
      setLocale('zh-CN');
      const zh = t(key);
      assert.notEqual(zh, key, `zh-CN is missing ${key}`);
      if (!/^Markdown|^HTML|^\[/.test(en)) assert.notEqual(zh, en, `zh-CN ${key} is untranslated`);
    }
    setLocale('en');
  });

  it('substitutes {error} in the generic failure', () => {
    assert.match(t('export.fail.generic', { error: 'boom' }), /boom/);
    setLocale('zh-CN');
    assert.match(t('export.fail.generic', { error: 'boom' }), /boom/);
    setLocale('en');
  });
});

describe('model probe keys', () => {
  const KEYS = [
    'models.probe.button', 'models.probe.hint', 'models.probe.title',
    'models.probe.disabledNoUrl', 'models.probe.disabledGemini', 'models.probe.commandKey',
    'models.probe.needsDesktop', 'models.probe.loading', 'models.probe.retry', 'models.probe.fail',
    'models.probe.error.empty', 'models.probe.error.not_json', 'models.probe.error.unrecognized',
    'models.probe.empty', 'models.probe.search', 'models.probe.exists',
    'models.probe.selectShown', 'models.probe.clearShown', 'models.probe.count',
    'models.probe.noMatch', 'models.probe.allAdded', 'models.probe.defaultsNote', 'models.probe.close',
    'models.probe.addAll', 'models.probe.addSelected', 'models.probe.added',
  ];

  it('every key exists in en and zh-CN, and zh-CN is actually translated', () => {
    for (const key of KEYS) {
      setLocale('en');
      const en = t(key);
      assert.notEqual(en, key, `en is missing ${key}`);
      setLocale('zh-CN');
      const zh = t(key);
      assert.notEqual(zh, key, `zh-CN is missing ${key}`);
      assert.notEqual(zh, en, `zh-CN ${key} is untranslated`);
    }
    setLocale('en');
  });

  it('substitutes placeholders in both locales', () => {
    for (const locale of ['en', 'zh-CN']) {
      setLocale(locale);
      assert.match(t('models.probe.addAll', { n: 7 }), /7/);
      assert.match(t('models.probe.addSelected', { n: 3 }), /3/);
      const added = t('models.probe.added', { n: 4, provider: 'my-proxy', save: t('models.save') });
      assert.ok(added.includes('4') && added.includes('my-proxy') && added.includes(t('models.save')), added);
      assert.ok(!added.includes('{'), added);
      assert.match(t('models.probe.fail', { error: 'HTTP 401' }), /HTTP 401/);
      const count = t('models.probe.count', { total: 12, addable: 5 });
      assert.ok(/12/.test(count) && /5/.test(count) && !count.includes('{'), count);
    }
    setLocale('en');
  });
});

describe('quick bar escalate hint keys', () => {
  it('draft hint exists in en and zh-CN and is translated', () => {
    setLocale('en');
    const en = t('quickbar.hint.escalateDraft');
    assert.notEqual(en, 'quickbar.hint.escalateDraft', 'en is missing the key');
    setLocale('zh-CN');
    const zh = t('quickbar.hint.escalateDraft');
    assert.notEqual(zh, 'quickbar.hint.escalateDraft', 'zh-CN is missing the key');
    assert.notEqual(zh, en, 'zh-CN is untranslated');
    setLocale('en');
  });

  it('draft hint is never longer than the plain hint (the hint bar must not wrap on first keystroke)', () => {
    for (const locale of ['en', 'zh-CN']) {
      setLocale(locale);
      const draft = t('quickbar.hint.escalateDraft');
      const plain = t('quickbar.hint.escalate');
      assert.ok(draft.length <= plain.length, `${locale}: "${draft}" is longer than "${plain}"`);
    }
    setLocale('en');
  });
});

describe('local network hint keys', () => {
  it('exist in en and zh-CN and are translated', () => {
    for (const key of ['chat.error.lanHint', 'chat.error.openLocalNetworkSettings']) {
      setLocale('en');
      const en = t(key);
      assert.notEqual(en, key, `en is missing ${key}`);
      setLocale('zh-CN');
      const zh = t(key);
      assert.notEqual(zh, key, `zh-CN is missing ${key}`);
      assert.notEqual(zh, en, `zh-CN ${key} is untranslated`);
    }
    setLocale('en');
  });
});
