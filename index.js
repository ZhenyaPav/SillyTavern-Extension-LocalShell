import {
    eventSource,
    event_types,
    extension_prompt_roles,
    extension_prompt_types,
} from '../../../../script.js';

const PLUGIN_BASE = '/api/plugins/local-shell';
const SETTINGS_KEY = 'local_shell';
const TOOL_NAME = 'run_shell';
const PROMPT_KEY_SKILLS = 'local_shell_skills';

const DEFAULT_SETTINGS = {
    enabled: true,
    requireConfirmation: false,
    autoBootstrap: true,
    autoBootstrapInGroups: false,
    injectSkills: true,
    groupMode: 'char-and-shared',
    timeoutSeconds: 30,
};

function getSettings() {
    const context = SillyTavern.getContext();
    if (!context.extensionSettings[SETTINGS_KEY]) {
        context.extensionSettings[SETTINGS_KEY] = { ...DEFAULT_SETTINGS };
    }
    const settings = context.extensionSettings[SETTINGS_KEY];
    for (const [key, value] of Object.entries(DEFAULT_SETTINGS)) {
        if (settings[key] === undefined) {
            settings[key] = value;
        }
    }
    return settings;
}

function sanitizeSlug(raw, fallback = 'default') {
    if (typeof raw !== 'string') return fallback;
    const cleaned = raw
        .trim()
        .toLowerCase()
        .replace(/[^\p{L}\p{N}_-]+/gu, '_')
        .replace(/^[_-]+|[_-]+$/g, '')
        .slice(0, 64);
    return !cleaned || cleaned === '.' || cleaned === '..' ? fallback : cleaned;
}

function getActiveSandboxTarget() {
    const context = SillyTavern.getContext();
    const charName = context.name2 || 'default';
    const charSlug = sanitizeSlug(charName, 'default');
    const groupId = context.groupId ?? null;
    let groupName = null;
    if (groupId !== null && groupId !== undefined) {
        const groupObj = Array.isArray(context.groups)
            ? context.groups.find((g) => String(g.id) === String(groupId))
            : null;
        groupName = groupObj?.name || String(groupId);
    }
    return { charName, charSlug, groupName };
}

/**
 * Format plugin exec response as a plain string so ToolManager skips JSON.stringify.
 * @param {object} data
 * @returns {string}
 */
function formatExecResult(data) {
    const stdout = typeof data.stdout === 'string' ? data.stdout : '';
    const stderr = typeof data.stderr === 'string' ? data.stderr : '';
    const cleanExit = data.exitCode === 0 && !stderr && !data.timedOut && !data.truncated;

    if (cleanExit) {
        return stdout.length > 0 ? stdout : '(no output)';
    }

    const parts = [];
    if (stdout.length > 0) {
        parts.push(stdout.replace(/\n+$/, ''));
    }
    if (stderr.length > 0) {
        parts.push(`[stderr]\n${stderr.replace(/\n+$/, '')}`);
    }
    if (data.truncated) {
        parts.push('[output truncated]');
    }
    if (data.timedOut) {
        parts.push('[command timed out]');
    }
    if (data.exitCode !== 0 && data.exitCode !== null && data.exitCode !== undefined) {
        parts.push(`[exit code: ${data.exitCode}]`);
    }

    return parts.length > 0 ? parts.join('\n') : '(no output)';
}

function clearInjectedPrompts() {
    const context = SillyTavern.getContext();
    context.setExtensionPrompt(PROMPT_KEY_SKILLS, '', extension_prompt_types.IN_PROMPT, 0, false, extension_prompt_roles.SYSTEM);
}

function hasBootstrapInChat(chatArray, charSlug) {
    if (!Array.isArray(chatArray)) return false;
    const prefix = `call_bootstrap_${charSlug}_`;
    return chatArray.some((msg) =>
        Array.isArray(msg?.extra?.tool_invocations) &&
        msg.extra.tool_invocations.some((inv) => typeof inv?.id === 'string' && inv.id.startsWith(prefix)),
    );
}

function registerShellTool() {
    const context = SillyTavern.getContext();
    context.registerFunctionTool({
        name: TOOL_NAME,
        displayName: 'Local Shell',
        description:
            'Run a bash command inside your sandboxed Linux environment (bubblewrap). ' +
            'Your persistent home directory is /home/<char> ($HOME). ' +
            'In group chats, a shared group workspace may also be mounted at /shared. ' +
            'Shared skills (if any) are in /skills and personal skills in $HOME/skills.',
        parameters: {
            type: 'object',
            properties: {
                command: {
                    type: 'string',
                    description: 'The bash command to execute.',
                },
                cwd: {
                    type: 'string',
                    description: 'Optional working directory inside the sandbox (defaults to $HOME).',
                },
            },
            required: ['command'],
        },
        formatMessage: async (params) => {
            const cmd = String(params?.command ?? '').trim().replace(/\s+/g, ' ');
            const preview = cmd.length > 80 ? `${cmd.slice(0, 77)}...` : cmd;
            return `Running shell: ${preview}`;
        },
        action: async (params) => {
            const settings = getSettings();
            const context = SillyTavern.getContext();
            const command = String(params?.command ?? '');
            const cwd = params?.cwd ? String(params.cwd) : null;
            const { charName, charSlug, groupName } = getActiveSandboxTarget();

            if (!command.trim()) {
                return 'Error: command cannot be empty.';
            }

            if (settings.requireConfirmation) {
                const scopeNote = groupName
                    ? `/home/${charSlug} (group: ${groupName}, mode: ${settings.groupMode})`
                    : `/home/${charSlug}`;
                const approved = await context.Popup.show.confirm(
                    'Allow Local Shell Command?',
                    `Sandbox: ${scopeNote}${cwd ? `\nCWD: ${cwd}` : ''}\n\n${command}`,
                );
                if (!approved) {
                    return 'Command cancelled by user.';
                }
            }

            const response = await fetch(`${PLUGIN_BASE}/exec`, {
                method: 'POST',
                headers: context.getRequestHeaders(),
                body: JSON.stringify({
                    command,
                    char: charName,
                    group: groupName,
                    groupMode: settings.groupMode,
                    cwd,
                    timeoutMs: Math.max(1, Number(settings.timeoutSeconds) || 30) * 1000,
                }),
            });

            if (!response.ok) {
                let errMsg = `${response.status} ${response.statusText}`;
                try {
                    const errJson = await response.json();
                    if (errJson?.error) errMsg = errJson.error;
                } catch {
                    // Keep HTTP status
                }
                if (response.status === 404) {
                    return 'Error: local-shell server plugin not found. Ensure enableServerPlugins: true in config.yaml and restart SillyTavern.';
                }
                return `Error executing command: ${errMsg}`;
            }

            const data = await response.json();
            return formatExecResult(data);
        },
    });
}

function unregisterShellTool() {
    const context = SillyTavern.getContext();
    context.unregisterFunctionTool(TOOL_NAME);
}

function syncToolRegistration() {
    const settings = getSettings();
    if (settings.enabled) {
        registerShellTool();
    } else {
        unregisterShellTool();
        clearInjectedPrompts();
    }
}

/**
 * SillyTavern generate_interceptor hook (awaited before prompt assembly).
 * Injects compact <available_skills> and inserts /home/<char>/bootstrap.sh output
 * as a visible run_shell tool call once per chat per character (KV-cache stable).
 */
async function localShellGenerateInterceptor(coreChat, _contextSize, _abort, type) {
    const settings = getSettings();
    if (!settings.enabled || type === 'quiet') {
        if (!settings.enabled) clearInjectedPrompts();
        return;
    }

    const context = SillyTavern.getContext();
    const { charName, charSlug, groupName } = getActiveSandboxTarget();

    // 1. Skills discovery & compact progressive-disclosure prompt injection
    if (settings.injectSkills) {
        try {
            const resp = await fetch(`${PLUGIN_BASE}/skills?char=${encodeURIComponent(charName)}`, {
                method: 'GET',
                headers: context.getRequestHeaders(),
            });
            if (resp.ok) {
                const { skills } = await resp.json();
                if (Array.isArray(skills) && skills.length > 0) {
                    const lines = skills.map((s) =>
                        `- ${s.name} (${s.path})${s.description ? `: ${s.description}` : ''}`,
                    );
                    const block =
                        '<available_skills>\n' +
                        'When a task matches a skill below, read its SKILL.md via run_shell (e.g. `cat <path>`) before proceeding.\n' +
                        lines.join('\n') +
                        '\n</available_skills>';
                    context.setExtensionPrompt(
                        PROMPT_KEY_SKILLS,
                        block,
                        extension_prompt_types.IN_PROMPT,
                        0,
                        false,
                        extension_prompt_roles.SYSTEM,
                    );
                } else {
                    context.setExtensionPrompt(PROMPT_KEY_SKILLS, '', extension_prompt_types.IN_PROMPT, 0, false, extension_prompt_roles.SYSTEM);
                }
            }
        } catch (error) {
            console.warn('[LocalShell] Failed to fetch skills:', error);
        }
    } else {
        context.setExtensionPrompt(PROMPT_KEY_SKILLS, '', extension_prompt_types.IN_PROMPT, 0, false, extension_prompt_roles.SYSTEM);
    }

    // 2. Visible synthetic run_shell tool call for /home/<char>/bootstrap.sh (runs once per chat)
    const shouldBootstrap = settings.autoBootstrap && (!groupName || settings.autoBootstrapInGroups);
    if (shouldBootstrap && context.ToolManager?.saveFunctionToolInvocations) {
        if (!context.chatMetadata.local_shell_bootstrap_missing || typeof context.chatMetadata.local_shell_bootstrap_missing !== 'object') {
            context.chatMetadata.local_shell_bootstrap_missing = {};
        }
        const missingCache = context.chatMetadata.local_shell_bootstrap_missing;

        const alreadyPresent = hasBootstrapInChat(context.chat, charSlug) || hasBootstrapInChat(coreChat, charSlug);
        if (!alreadyPresent && !missingCache[charSlug]) {
            try {
                const resp = await fetch(`${PLUGIN_BASE}/bootstrap`, {
                    method: 'POST',
                    headers: context.getRequestHeaders(),
                    body: JSON.stringify({
                        char: charName,
                        group: groupName,
                        groupMode: settings.groupMode,
                        timeoutMs: Math.max(1, Number(settings.timeoutSeconds) || 30) * 1000,
                    }),
                });
                if (resp.ok) {
                    const res = await resp.json();
                    if (!res.exists) {
                        missingCache[charSlug] = true;
                        context.saveMetadataDebounced();
                    } else {
                        const resultText = formatExecResult({
                            stdout: res.output,
                            stderr: res.stderr,
                            exitCode: res.exitCode,
                            timedOut: res.timedOut,
                            truncated: res.truncated,
                        });
                        const invocation = {
                            id: `call_bootstrap_${charSlug}_${Date.now().toString(36)}`,
                            displayName: 'Local Shell (bootstrap)',
                            name: TOOL_NAME,
                            parameters: JSON.stringify({ command: `bash /home/${charSlug}/bootstrap.sh` }),
                            result: resultText,
                            error: res.exitCode !== 0 || Boolean(res.timedOut),
                            signature: null,
                            reasoning: null,
                        };
                        await context.ToolManager.saveFunctionToolInvocations([invocation]);
                        // Also append to coreChat so the current generation sees it immediately
                        const savedMessage = context.chat[context.chat.length - 1];
                        if (savedMessage && Array.isArray(coreChat)) {
                            coreChat.push(savedMessage);
                        }
                    }
                }
            } catch (error) {
                console.warn('[LocalShell] Bootstrap execution failed:', error);
            }
        }
    }
}

globalThis.localShellGenerateInterceptor = localShellGenerateInterceptor;

async function refreshStatusBox() {
    const box = $('#local_shell_status');
    if (!box.length) return;
    box.text('Checking server plugin...');
    try {
        const context = SillyTavern.getContext();
        const resp = await fetch(`${PLUGIN_BASE}/status`, {
            method: 'GET',
            headers: context.getRequestHeaders(),
        });
        if (!resp.ok) {
            box.text(
                resp.status === 404
                    ? 'Server plugin not loaded (404). Set enableServerPlugins: true in config.yaml and restart SillyTavern.'
                    : `Plugin error: ${resp.status} ${resp.statusText}`,
            );
            return;
        }
        const st = await resp.json();
        const ro = (st.roMounts || []).map((m) => `  RO ${m.guest} <- ${m.host}`).join('\n') || '  (none)';
        const rw = (st.rwMounts || []).map((m) => `  RW ${m.guest} <- ${m.host}`).join('\n') || '  (none)';
        box.text(
            `Backend: ${st.available ? st.version : `UNAVAILABLE (${st.version})`}\n` +
            `Homes: ${st.homesRoot}\n` +
            `Network: ${st.allowNetwork ? 'enabled' : 'disabled (--unshare-net)'}\n` +
            `RO mounts:\n${ro}\n` +
            `RW mounts:\n${rw}`,
        );
    } catch (error) {
        box.text(`Failed to reach plugin: ${error.message}`);
    }
}

function renderSettingsUI() {
    const settings = getSettings();
    const context = SillyTavern.getContext();

    const html = `
    <div class="local-shell-settings">
        <div class="inline-drawer">
            <div class="inline-drawer-toggle inline-drawer-header">
                <b>Local Shell (Bubblewrap)</b>
                <div class="inline-drawer-icon fa-solid fa-circle-chevron-down down"></div>
            </div>
            <div class="inline-drawer-content">
                <label class="checkbox_label" for="local_shell_enabled">
                    <input id="local_shell_enabled" type="checkbox" />
                    <span>Enable Local Shell (<code>run_shell</code>)</span>
                </label>
                <label class="checkbox_label" for="local_shell_confirm">
                    <input id="local_shell_confirm" type="checkbox" />
                    <span>Require confirmation before running commands</span>
                </label>
                <label class="checkbox_label" for="local_shell_bootstrap">
                    <input id="local_shell_bootstrap" type="checkbox" />
                    <span>Auto-run <code>/home/&lt;char&gt;/bootstrap.sh</code> as visible tool call</span>
                </label>
                <label class="checkbox_label" for="local_shell_bootstrap_groups">
                    <input id="local_shell_bootstrap_groups" type="checkbox" />
                    <span>Also auto-run <code>bootstrap.sh</code> in group chats</span>
                </label>
                <label class="checkbox_label" for="local_shell_skills">
                    <input id="local_shell_skills" type="checkbox" />
                    <span>Inject <code>&lt;available_skills&gt;</code> into system prompt</span>
                </label>

                <div class="local-shell-row">
                    <label for="local_shell_group_mode">Group workspace mode</label>
                    <select id="local_shell_group_mode" class="text_pole">
                        <option value="char-and-shared">Char home + /shared (recommended)</option>
                        <option value="group-only">Shared group home only</option>
                        <option value="char-only">Char home only</option>
                    </select>
                </div>

                <div class="local-shell-row">
                    <label for="local_shell_timeout">Command timeout (sec)</label>
                    <input id="local_shell_timeout" class="text_pole" type="number" min="1" max="120" style="width: 90px;" />
                </div>

                <div class="local-shell-actions">
                    <button id="local_shell_refresh_bootstrap" class="menu_button" type="button">
                        <i class="fa-solid fa-rotate"></i> Refresh Bootstrap
                    </button>
                    <button id="local_shell_check_status" class="menu_button" type="button">
                        <i class="fa-solid fa-circle-info"></i> Status
                    </button>
                </div>

                <div id="local_shell_status" class="local-shell-status">Click Status to check server plugin.</div>
            </div>
        </div>
    </div>`;

    $('#extensions_settings').append(html);

    $('#local_shell_enabled')
        .prop('checked', settings.enabled)
        .on('change', function () {
            settings.enabled = $(this).prop('checked');
            context.saveSettingsDebounced();
            syncToolRegistration();
        });

    $('#local_shell_confirm')
        .prop('checked', settings.requireConfirmation)
        .on('change', function () {
            settings.requireConfirmation = $(this).prop('checked');
            context.saveSettingsDebounced();
        });

    $('#local_shell_bootstrap')
        .prop('checked', settings.autoBootstrap)
        .on('change', function () {
            settings.autoBootstrap = $(this).prop('checked');
            context.saveSettingsDebounced();
        });

    $('#local_shell_bootstrap_groups')
        .prop('checked', settings.autoBootstrapInGroups)
        .on('change', function () {
            settings.autoBootstrapInGroups = $(this).prop('checked');
            context.saveSettingsDebounced();
        });

    $('#local_shell_skills')
        .prop('checked', settings.injectSkills)
        .on('change', function () {
            settings.injectSkills = $(this).prop('checked');
            context.saveSettingsDebounced();
            if (!settings.injectSkills) {
                context.setExtensionPrompt(PROMPT_KEY_SKILLS, '', extension_prompt_types.IN_PROMPT, 0, false, extension_prompt_roles.SYSTEM);
            }
        });

    $('#local_shell_group_mode')
        .val(settings.groupMode)
        .on('change', function () {
            settings.groupMode = String($(this).val());
            context.saveSettingsDebounced();
        });

    $('#local_shell_timeout')
        .val(settings.timeoutSeconds)
        .on('change', function () {
            const parsed = Math.min(120, Math.max(1, Number($(this).val()) || 30));
            settings.timeoutSeconds = parsed;
            $(this).val(parsed);
            context.saveSettingsDebounced();
        });

    $('#local_shell_refresh_bootstrap').on('click', () => {
        const ctx = SillyTavern.getContext();
        if (ctx.chatMetadata?.local_shell_bootstrap_missing) {
            ctx.chatMetadata.local_shell_bootstrap_missing = {};
            ctx.saveMetadataDebounced();
        }
        if (typeof toastr !== 'undefined') {
            toastr.info('Bootstrap cache cleared. Delete any existing bootstrap tool message in chat to re-run it on the next turn.', 'Local Shell');
        }
    });

    $('#local_shell_check_status').on('click', () => {
        refreshStatusBox();
    });

    refreshStatusBox();
}

jQuery(() => {
    renderSettingsUI();
    syncToolRegistration();
    eventSource.on(event_types.CHAT_CHANGED, () => {
        clearInjectedPrompts();
    });
});
