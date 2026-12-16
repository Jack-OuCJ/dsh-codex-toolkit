window.__ModuleLoader__.load({
  id: '@local/dsh-codex-toolkit',
  meta: () => ({
    stylesheets: {
      'codex-image-preview.css': { text: () => `
        .dsh-codex-image-preview {
          display: grid;
          justify-items: start;
          min-inline-size: 0;
          gap: 4px;
          padding-block: 2px;
          color: var(--dsw-alias-label-secondary);
          font-size: var(--dsh-content-font-size-secondary, 13px);
          line-height: 1.5;
        }
        .dsh-codex-image-preview__title { color: var(--dsw-alias-label-primary); }
        .dsh-codex-image-preview__error { color: var(--dsw-alias-state-error-primary); }
        .dsh-codex-image-preview__progress {
          inline-size: 96px;
          max-inline-size: 100%;
          block-size: 4px;
          accent-color: var(--dsw-alias-brand-primary);
        }
        @media (prefers-reduced-motion: reduce) {
          .dsh-codex-image-preview__progress { display: none; }
        }
        .dsh-codex-settings {
          display: grid; gap: 20px; min-width: 0; font-size: 14px; line-height: 1.5;
          color: var(--dsw-alias-label-primary); overflow-wrap: anywhere;
        }
        .dsh-codex-settings__group { min-width: 0; }
        .dsh-codex-settings__group h3 { font-weight: 600; font-size: 15px; margin: 0 0 4px; }
        .dsh-codex-settings__row, .dsh-codex-settings__actions {
          display: flex; align-items: center; gap: 8px 16px; justify-content: space-between;
          padding: 12px 0; flex-wrap: wrap;
        }
        .dsh-codex-settings__row > div { flex: 1 1 180px; min-width: 0; }
        .dsh-codex-settings__row + .dsh-codex-settings__row { border-top: 1px solid var(--dsw-alias-border-l1); }
        .dsh-codex-settings small { display: block; font-size: 13px; color: var(--dsw-alias-label-secondary); }
        .dsh-codex-settings :is(input, select, button) {
          font: inherit; color: inherit; background: var(--dsw-alias-bg-layer-1);
          border: 1px solid var(--dsw-alias-border-l2); border-radius: 8px;
          padding: 5px 10px; max-width: 100%; min-width: 0; box-sizing: border-box;
        }
        .dsh-codex-settings input[type=number] { width: 110px; }
        .dsh-codex-settings :is(button,select) { cursor: pointer; }
        .dsh-codex-settings :is(input,select,button):disabled { cursor: default; opacity: .5; }
        .dsh-codex-settings :focus-visible { outline: 2px solid var(--dsw-alias-brand-primary); outline-offset: 2px; }
        .dsh-codex-settings button[role=switch] {
          width: 36px; height: 20px; padding: 2px; border: 0; border-radius: 999px;
          background: var(--dsw-alias-border-l3, var(--dsw-alias-border-l2)); flex: 0 0 auto;
        }
        .dsh-codex-settings button[role=switch] span {
          display: block; width: 16px; height: 16px; border-radius: 50%;
          background: var(--dsw-alias-switch-thumb, var(--dsw-alias-bg-base));
        }
        .dsh-codex-settings button[aria-checked=true], .dsh-codex-settings button[type=submit] {
          background: var(--dsw-alias-brand-primary); border-color: var(--dsw-alias-brand-primary);
          color: var(--dsw-alias-label-primary-foreground, var(--dsw-alias-bg-base));
        }
        .dsh-codex-settings button[aria-checked=true] span { transform: translateX(16px); background: currentColor; }
        .dsh-codex-settings__actions {
          position: sticky; bottom: 0; background: var(--dsw-alias-bg-base); gap: 8px;
          border-top: 1px solid var(--dsw-alias-border-l1);
        }
        .dsh-codex-settings__actions small { flex: 1 1 150px; }
        .dsh-codex-settings [role=alert] { color: var(--dsw-alias-state-error-primary); }
      ` },
    },
  }),
  factory(require) {
    const { createElement: h, useEffect, useId, useState, useSyncExternalStore } = require('react')
    const slot = 'tool.call.toolview'
    const locale = 'codex.toolkit'
    const namespace = 'codex-toolkit'
    const dictionaries = {
      en: {
        toolkit: 'Codex toolkit',
        environment: 'Environment', checking: 'Checking…', recheck: 'Check again', checkFailed: 'Could not check the local environment.',
        login: 'Codex sign-in', ready: 'Unexpired sign-in found', refresh: 'Needs refresh', missingLogin: 'Not signed in', unknownLogin: 'Unknown',
        loginHint: 'Checks local records, not account access. Sign in under Settings → Models → OpenAI Codex.',
        mediaHint: 'Audio and video analysis require both tools. Image generation does not.',
        detected: 'Available', absent: 'Unavailable',
        overview: 'Uses your OpenAI Codex subscription. Prompts, sampled frames and selected audio are sent to OpenAI.',
        tools: 'Tools', imageEnabled: 'Image generation', audioEnabled: 'Audio analysis', videoEnabled: 'Video analysis',
        imageEnabledHint: 'Generate and preview images with gpt-image-2.',
        audioEnabledHint: 'Transcribe and analyze recordings. Video sound has a separate switch.',
        videoEnabledHint: 'Analyze up to 60 seconds of timestamped frames per request.',
        analysis: 'Media analysis', analysisModel: 'Analysis model',
        analysisModelHint: 'Enter a Codex model ID that supports the selected inputs. This does not change your chat model.',
        sampling: 'Video sampling', samplingHint: 'Target frames per clip. More frames use more tokens.',
        sparse: 'Sparse · 6 frames', auto: 'Auto · 12 frames', dense: 'Dense · 24 frames',
        videoAudio: 'Include video sound', videoAudioHint: 'Turn off to send frames only, even when a video has audio.',
        advanced: 'Advanced', timeoutMs: 'Request timeout (seconds)', timeoutMsHint: 'Applies to all three tools. Range: 1–600 seconds.',
        loading: 'Loading settings…', noForm: 'Settings unavailable. Check that the Codex toolkit is enabled.',
        readOnly: 'These settings are read-only.', discard: 'Discard', save: 'Save changes',
        saving: 'Saving…', saved: 'Settings saved.', dirty: 'Unsaved changes',
        invalidModel: 'Use 1–128 letters, numbers, dots, hyphens or underscores.',
        invalidTimeout: 'Enter 1–600 seconds with up to three decimal places.',
        saveFailedSettings: 'Could not save. Check your connection and try again.',
        conflict: 'Settings changed elsewhere. Discard this draft to load the latest values.',
        title: 'Codex image generation',
        preparing: 'Preparing image request…',
        generating: 'Generating image…',
        cancelled: 'Image generation cancelled before dispatch',
        cancelledAfterDispatch: 'Image request stopped. Codex may still have used quota.',
        failed: 'Image generation failed. Review the request before trying again.',
        auth: 'Check your OpenAI Codex sign-in under Settings → Models.',
        denied: 'Check whether Codex image generation is available for this account and workspace.',
        limit: 'Codex reached a usage limit. Check your usage before trying again.',
        unknown: 'Codex did not confirm the result. Check your usage before trying again.',
        saveFailed: 'Codex generated the image, but DSH couldn’t attach it to the session.',
        missing: 'No image was attached to this result.',
        unavailable: 'The image is attached, but a preview is not available in this profile.',
      },
      zh: {
        toolkit: 'Codex 工具箱',
        environment: '环境检测', checking: '正在检测…', recheck: '重新检测', checkFailed: '未能检测本地环境。',
        login: 'Codex 登录', ready: '有未过期的登录记录', refresh: '需要刷新登录', missingLogin: '未登录', unknownLogin: '状态未知',
        loginHint: '仅检查本地记录，不验证账号权限。可在「设置 → 模型 → OpenAI Codex」中登录。',
        mediaHint: '音视频分析需要这两项工具，生图不需要。',
        detected: '可用', absent: '不可用',
        overview: '使用当前 OpenAI Codex 订阅额度。提示词、抽取的画面和选定的音频会发给 OpenAI。',
        tools: '工具开关', imageEnabled: '图片生成', audioEnabled: '音频理解', videoEnabled: '视频理解',
        imageEnabledHint: '使用 gpt-image-2 生图并在对话中预览。',
        audioEnabledHint: '转写录音、分析声音。视频中的声音由下方开关单独控制。',
        videoEnabledHint: '结合带时间戳的画面分析视频，每次最多 60 秒。',
        analysis: '音视频分析', analysisModel: '分析模型',
        analysisModelHint: '填写支持相应输入的 Codex 模型 ID，不影响当前对话模型。',
        sampling: '视频采样', samplingHint: '每段视频的目标帧数。帧数越多，消耗的 Token 越多。',
        sparse: '稀疏 · 6 帧', auto: '自动 · 12 帧', dense: '密集 · 24 帧',
        videoAudio: '包含视频声音', videoAudioHint: '关闭后只发送画面，即使视频带有音轨。',
        advanced: '高级设置', timeoutMs: '请求超时（秒）', timeoutMsHint: '适用于三个工具，范围为 1–600 秒。',
        loading: '正在加载设置…', noForm: '无法读取设置，请确认 Codex 工具箱已启用。',
        readOnly: '当前设置为只读。', discard: '放弃更改', save: '保存更改',
        saving: '正在保存…', saved: '设置已保存。', dirty: '有未保存的更改',
        invalidModel: '请填写 1–128 位字母、数字、点、连字符或下划线。',
        invalidTimeout: '请输入 1–600 秒，最多保留三位小数。',
        saveFailedSettings: '未能保存，请检查连接后重试。',
        conflict: '设置已在其他位置更改，请放弃当前更改后读取最新值。',
        title: 'Codex 生图',
        preparing: '正在准备生图请求…',
        generating: '正在生成图像…',
        cancelled: '已取消，未发出生图请求',
        cancelledAfterDispatch: '已停止等待，Codex 可能已消耗额度',
        failed: '图像生成失败，请检查请求后重试',
        auth: '请在「设置 → 模型」中检查 OpenAI Codex 的登录状态',
        denied: '请确认当前账号和工作区是否有 Codex 生图权限',
        limit: 'Codex 已达到使用上限，请检查用量后重试',
        unknown: 'Codex 未确认生成结果，请先检查用量再决定是否重试',
        saveFailed: 'Codex 已生成图像，但 DSH 无法将它附加到会话',
        missing: '此结果未附带图像',
        unavailable: '图像已附加到会话，但当前配置不提供预览',
      },
    }

    function notice(label, error = false) {
      return h('span', {
        role: 'status',
        className: error ? 'dsh-codex-image-preview__error' : undefined,
      }, label)
    }

    function failureKey(code) {
      switch (code) {
        case 'CODEX_IMAGE_AUTH_FAILED':
        case 'CODEX_IMAGE_AUTH_REQUIRED':
          return 'auth'
        case 'CODEX_IMAGE_ACCESS_DENIED':
          return 'denied'
        case 'CODEX_IMAGE_LIMIT':
          return 'limit'
        case 'CODEX_IMAGE_OUTCOME_UNKNOWN':
        case 'TOOL_TIMEOUT':
          return 'unknown'
        case 'CODEX_IMAGE_ATTACHMENT_FAILED':
          return 'saveFailed'
        default:
          return 'failed'
      }
    }

    function pending(text) {
      return [notice(text), h('progress', {
        className: 'dsh-codex-image-preview__progress',
        'aria-hidden': true,
      })]
    }

    function gallery(attachment, loadImage, renderFactorySlot, t) {
      return renderFactorySlot('conversation.images.content', {
        images: [{ attachment }], loadImage, align: 'start',
      }, { fallback: notice(t('unavailable')) })
    }

    function CodexImageView({ phase, block, loadImage, renderFactorySlot, t }) {
      let content
      if (phase !== 'result') {
        content = pending(t(phase === 'preparing' ? 'preparing' : 'generating'))
      } else if (block.isError) {
        const code = block.error?.code
        if (code === 'ABORTED_BEFORE_DISPATCH') content = [notice(t('cancelled'))]
        else if (code === 'ABORTED' || (block.error?.name === 'AbortError' && code !== 'TOOL_TIMEOUT')) {
          content = [notice(t('cancelledAfterDispatch'))]
        } else content = [notice(t(failureKey(code)), true)]
      } else {
        const image = block.content.find(part => part.type === 'image' && part.attachment)
        content = [image === undefined
          ? notice(t('missing'), true)
          : gallery(image.attachment, loadImage, renderFactorySlot, t)]
      }
      return h('div', { className: 'dsh-codex-image-preview' },
        h('span', { className: 'dsh-codex-image-preview__title' }, t('title')), ...content)
    }

    const group = (title, ...rows) => h('section', { className: 'dsh-codex-settings__group' }, h('h3', null, title), ...rows)
    const row = (...children) => h('div', { className: 'dsh-codex-settings__row' }, ...children)

    function Environment({ ctx, t, ready }) {
      const [attempt, retry] = useState(0)
      const [state, setState] = useState(null)
      useEffect(() => {
        let active = true
        async function check() {
          try {
            if (!await ready || !active) throw new Error('RPC mount unavailable')
            const result = await ctx.get('remote.codexToolkit').status()
            if (!result.ok) throw new Error(result.error?.code || 'RPC unavailable')
            if (active) setState(result.value || false)
          } catch (error) {
            if (active) console.warn('Codex toolkit check:', error.message)
            if (active) setState(false)
          }
        }
        void check()
        return () => { active = false }
      }, [ctx, ready, attempt])
      const loginKey = { ready: 'ready', refresh: 'refresh', missing: 'missingLogin' }[state?.login] ?? 'unknownLogin'
      return group(t('environment'),
        row(h('div', { role: 'status' }, state
          ? h('div', null, `${t('login')} · ${t(loginKey)}`, h('small', null, t('loginHint')))
          : t(state === null ? 'checking' : 'checkFailed')),
        h('button', { type: 'button', disabled: state === null, onClick() { setState(null); retry(i => i + 1) } }, t('recheck'))),
        state && row(h('div', null, `FFmpeg · ${t(state.ffmpeg ? 'detected' : 'absent')}　ffprobe · ${t(state.ffprobe ? 'detected' : 'absent')}`,
          h('small', null, t('mediaHint')))))
    }

    function Settings({ ctx, t, ready, form }) {
      const id = useId()
      const snapshot = useSyncExternalStore(listener => form.subscribe(listener), () => form.getSnapshot())
      const [draft, setDraft] = useState(null)
      const [status, setStatus] = useState('')
      const environment = h(Environment, { ctx, t, ready })
      const container = { className: 'dsh-codex-settings' }
      if (snapshot.status !== 'ready' || !snapshot.value) {
        return h('div', container, notice(t(snapshot.status === 'loading' ? 'loading' : 'noForm')), environment)
      }
      const { writable, revision, value } = snapshot
      const values = draft?.values ?? { ...value, timeoutMs: String(value.timeoutMs / 1000) }
      const saving = status === 'saving'
      const stale = draft !== null && draft.revision !== revision && !saving
      const disabled = saving || !writable || stale
      const timeout = Math.round(Number(values.timeoutMs) * 1000)
      const errors = {
        timeoutMs: /^\d+(\.\d{1,3})?$/.test(values.timeoutMs) && timeout >= 1000 && timeout <= 600000 ? '' : 'invalidTimeout',
        analysisModel: /^[\w.-]{1,128}$/.test(values.analysisModel.trim()) ? '' : 'invalidModel',
      }
      const ops = Object.entries({ ...values, timeoutMs: timeout, analysisModel: values.analysisModel.trim() })
        .filter(([key, next]) => value[key] !== next)
        .map(([key, next]) => ({ op: 'set', path: [key], value: next }))
      const canSave = !disabled && draft !== null && ops.length > 0 && !Object.values(errors).some(Boolean)
      function edit(field, next) {
        setStatus('')
        setDraft({ revision, values: { ...values, [field]: next } })
      }
      async function submit(event) {
        event.preventDefault()
        if (!canSave) return
        setStatus('saving')
        try {
          if (await form.mutate(ops, draft.revision)) {
            setDraft(null)
            setStatus('saved')
            return
          }
        } catch { /* Keep the draft on transport errors. */ }
        setStatus('saveFailedSettings')
      }
      function field(key) {
        const current = values[key]
        const props = { id: `${id}-${key}`, disabled, 'aria-describedby': `${id}-${key}-hint` }
        let control
        if (typeof current === 'boolean') {
          control = h('button', { ...props, type: 'button', role: 'switch', 'aria-checked': current,
            onClick: () => edit(key, !current) }, h('span', { 'aria-hidden': true }))
        } else if (key === 'sampling') {
          control = h('select', { ...props, value: current, onChange: e => edit(key, e.target.value) },
            ...['sparse', 'auto', 'dense'].map(mode => h('option', { key: mode, value: mode }, t(mode))))
        } else {
          control = h('input', { ...props, value: current, 'aria-invalid': !!errors[key],
            ...key === 'timeoutMs' ? { type: 'number', min: 1, max: 600, step: 0.001 } : { type: 'text', spellCheck: false, autoCapitalize: 'none' },
            onChange: e => edit(key, e.target.value) })
        }
        return row(h('div', null, h('label', { htmlFor: props.id }, t(key)),
          h('small', { id: props['aria-describedby'], role: errors[key] ? 'alert' : undefined }, t(errors[key] || `${key}Hint`))), control)
      }
      const message = !writable ? 'readOnly' : stale ? 'conflict' : status || (draft && ops.length ? 'dirty' : '')
      return h('form', { ...container, onSubmit: submit, noValidate: true, 'aria-label': t('toolkit') },
        h('small', null, t('overview')),
        group(t('tools'), field('imageEnabled'), field('audioEnabled'), field('videoEnabled')),
        group(t('analysis'), field('analysisModel'), field('sampling'), field('videoAudio')),
        group(t('advanced'), field('timeoutMs')),
        environment,
        h('div', { className: 'dsh-codex-settings__actions' },
          h('small', { role: stale || message === 'saveFailedSettings' ? 'alert' : 'status' }, message && t(message)),
          h('button', { type: 'button', disabled: !draft || saving, onClick() { setDraft(null); setStatus('') } }, t('discard')),
          h('button', { type: 'submit', disabled: !canSave }, t('save'))))
    }

    return {
      inject: ['slots', 'locale', 'configForms', 'remote'],
      apply(ctx) {
        const ready = ctx.remote.$mount({
          package: '@local/dsh-codex-toolkit',
          descriptors: [{ id: 'codexToolkit/status', service: 'codexToolkit', namespace: 'codexToolkit', method: 'status',
            invocation: { kind: 'direct' }, parameters: [], result: { mode: 'src-json' } }],
        }).then(() => true, error => { console.warn('Codex toolkit status registration:', error.message); return false })
        for (const [language, dictionary] of Object.entries(dictionaries)) {
          ctx.effect(() => ctx.locale.register(locale, language, dictionary), 'codex toolkit: locale')
        }
        const t = ctx.locale.bind(locale)
        const form = ctx.configForms.get(namespace)
        ctx.slots.inject('settings.section', () => ctx.slots.register({
          name: 'settings.section', id: namespace, order: 18, locale, label: () => t('toolkit'),
        }, () => h(Settings, { ctx, t, ready, form })))
        ctx.slots.inject(slot, () => ctx.slots.register({
          name: slot,
          key: 'codex_generate_image',
          locale,
        }, CodexImageView))
      },
    }
  },
})
