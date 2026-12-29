// 只在 macOS 验证机运行。先直接打开打包产物，再用单独编译的测试副本检验原生 IPC。
// 两次启动各用临时 HOME，正式的 index.html 和 .app 均不插入测试逻辑。
import assert from 'node:assert/strict'
import { execFileSync, spawn } from 'node:child_process'
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { once } from 'node:events'

assert.equal(process.platform, 'darwin')
assert.equal(process.env.TOKENMETER_E2E_DISABLE_CREDENTIALS, '1')
const target = resolve(process.env.CARGO_TARGET_DIR || 'src-tauri/target')
const scratch = mkdtempSync(join(tmpdir(), 'tokenmeter-mac-'))

function sample(home, age) {
  const folder = join(home, 'Library/Application Support/TokenMeter')
  const codex = join(home, '验证目录')
  const id = '20000000-0000-0000-0000-000000000023'
  mkdirSync(folder, { recursive: true })
  mkdirSync(join(codex, 'sessions'), { recursive: true })
  const file = join(folder, 'tokenmeter-v2.json')
  writeFileSync(file, JSON.stringify({ prefs: { roots: { codex }, codex_archive: false }, reduce_motion: 'on' }))
  const usage = { input_tokens: 80, cached_input_tokens: 40, output_tokens: 20, total_tokens: 100, reasoning_output_tokens: 5 }
  const start = Date.now() - age
  const rows = [
    ['session_meta', { id, cwd: join(home, 'demo'), source: 'cli', model_provider: 'openai' }],
    ['turn_context', { model: 'gpt-5.2' }],
    ['event_msg', { type: 'token_count', info: { total_token_usage: usage, last_token_usage: usage } }],
  ].map(([type, payload], i) => JSON.stringify({ type, timestamp: new Date(start + 1000 * i).toISOString(), payload }))
  writeFileSync(join(codex, 'sessions', 'rollout-' + new Date(start).toISOString().slice(0, 19).replaceAll(':', '-') + '-' + id + '.jsonl'), rows.join('\n') + '\n')
  return { file, folder, codex }
}

async function launch(exe, label, verify, age = 120_000) {
  const home = join(scratch, label)
  const { file, folder, codex } = sample(home, age)
  const child = spawn(exe, [], {
    stdio: 'inherit',
    env: {
      HOME: home, CFFIXED_USER_HOME: home, TMPDIR: tmpdir(), PATH: process.env.PATH,
      // WKWebView 使用系统时区。只给 Rust 进程设置 TZ 会在跨日时让双方看到不同的今天。
      CODEX_HOME: codex, TOKENMETER_E2E_DISABLE_CREDENTIALS: '1',
    },
  })
  const exited = once(child, 'exit')
  async function wait(description, condition) {
    for (let i = 0; i < 400; i++) {
      if (child.exitCode !== null || child.signalCode) throw Error(label + ' exited during ' + description)
      if (condition()) return
      await delay(150)
    }
    throw Error(label + ' timed out at ' + description)
  }
  try {
    await wait('isolated application data', () => existsSync(join(folder, 'tokenmeter.lock')))
    await verify(child.pid, wait, () => JSON.parse(readFileSync(file, 'utf8')))
  } finally {
    if (child.exitCode === null && !child.signalCode) child.kill('SIGTERM')
    await exited
  }
}

await launch(join(target, 'release/bundle/macos/TokenMeter.app/Contents/MacOS/TokenMeter'), 'bundle', pid => {
  // 仅读本次进程的窗口尺寸与可见性，不需要屏幕录制或辅助功能授权。
  execFileSync('swift', ['-e', `
    import AppKit
    import CoreGraphics

    let pid = pid_t(${pid})
    func shown() -> Bool {
      let windows = CGWindowListCopyWindowInfo(.optionOnScreenOnly, kCGNullWindowID) as? [[String: Any]] ?? []
      return windows.contains { record in
        guard record[kCGWindowOwnerPID as String] as? Int32 == pid,
              let size = record[kCGWindowBounds as String] as? [String: Any] else { return false }
        return (size["Width"] as? Double ?? 0) >= 800 && (size["Height"] as? Double ?? 0) >= 580
      }
    }
    func confirm(_ state: Bool) {
      for _ in 0..<120 {
        if shown() == state { return }
        RunLoop.current.run(until: Date(timeIntervalSinceNow: 0.1))
      }
      fatalError("macOS dashboard visibility did not change")
    }
    confirm(true)
    guard let app = NSRunningApplication(processIdentifier: pid) else { fatalError("no app") }
    app.hide()
    confirm(false)
    app.unhide()
    app.activate(options: [.activateAllWindows])
    confirm(true)
    print("Packaged dashboard opened, hid and restored")
  `], { stdio: 'inherit', timeout: 90000 })
})

// 页面加载后逐步操作已有控件，不替换原生调用或返回值。
async function checkDashboard() {
  const first = selector => document.querySelector(selector)
  async function wait(selector, valid = () => true) {
    window.ciStep = selector
    for (let i = 0; i < 250; i++) {
      const element = first(selector)
      if (element && valid(element)) return element
      await new Promise(resolve => setTimeout(resolve, 80))
    }
    throw Error('Dashboard did not reach ' + selector)
  }
  const click = async selector => (await wait(selector)).click()
  await wait('html[data-mac-dashboard].meter-ready')
  await click('#periodSelect [data-period=allTime]')
  await wait('#periodSelect [data-period=allTime][aria-pressed=true]')
  await wait('#dashHeroTokens', el => el.textContent.trim() === '100')
  await click('#dashWorkPanel [data-session-key]')
  await wait('#dashDrawer .dash-component')
  await wait('#dashDrawer', () => [...document.querySelectorAll('#dashDrawer .dash-component strong')]
    .map(el => Number(el.textContent)).sort((a,b) => a-b).join(',') === '20,40,40')
  await click('#dashDrawerClose')
  await click('#dashSettingsTrigger')
  await click('#meterLocal')
  await wait('#macSettings[open] .sync-row [role=status]')
  await click('#macSettings .mac-tabs button:last-child')
  await wait('#macSettings .source input', el => el.checked)
  await click('#macSettings header button')
  await click('#trendsTab')
  await wait('#dashChart .bar-seg')
  await click('#activityTab')
  await click('[data-view="2d"]')
  await wait('#dashHeatmap .heat[role=button]')
  await click('#dashSettingsTrigger')
  const motion = await wait('#meterMotion')
  motion.value = 'off'
  motion.dispatchEvent(new Event('change', { bubbles: true }))
}

// 测试宿主复用同一份生产前端。只在临时 Rust 副本装入页面观察器，既不改原 .app 也不增加 IPC 接口。
const host = mkdtempSync(resolve('.tmp-macos-ui-'))
for (const entry of ['Cargo.toml', 'Cargo.lock', 'build.rs', 'tauri.conf.json', 'tauri.macos.conf.json', 'capabilities', 'src']) {
  cpSync(join('src-tauri', entry), join(host, entry), {recursive:true})
}
const snapshot = join(host, 'src/usage/snapshot.rs')
const collect = readFileSync(snapshot, 'utf8')
const remember = 'cache.remember(state, &data);'
assert.equal(collect.split(remember).length, 2)
writeFileSync(snapshot, collect.replace(remember, `eprintln!(
            "Test snapshot local={} zone={} groups={} date={:?} issues={}",
            chrono::Local::now().date_naive(), state.collected.zone, data.groups.len(),
            data.groups.first().map(|g| &g.day), data.issues
        );
        ` + remember))
const startup = join(host, 'src/macos.rs')
const before = readFileSync(startup, 'utf8')
const marker = '.setup(move |app| {'
assert.equal(before.split(marker).length, 2)
writeFileSync(join(host, 'src/check.js'), `
  window.ciStep = 'start'
  void (` + checkDashboard.toString() + `)()
    .then(() => {window.ciStep = 'motion dispatched'})
    .catch(e => {window.ciStep += ' failed ' + e.name})
`)
writeFileSync(startup, before.replace(marker, `.on_page_load(|webview, load| {
            if !matches!(load.event(), tauri::webview::PageLoadEvent::Finished) { return; }
            eprintln!("Dashboard webview loaded");
            webview.eval(include_str!("check.js")).expect("start dashboard test");
            let page = webview.clone();
            std::thread::spawn(move || {
                for _ in 0..30 {
                    std::thread::sleep(std::time::Duration::from_secs(2));
                    let _ = page.eval_with_callback(r#"JSON.stringify({
                        step:window.ciStep, route:location.hash, hidden:document.hidden,
                        date:new Date().toLocaleDateString('sv-SE'), zone:Intl.DateTimeFormat().resolvedOptions().timeZone,
                        ready:document.documentElement.classList.contains('meter-ready'),
                        tokens:document.getElementById('dashHeroTokens')?.textContent?.slice(0,15),
                        loading:document.getElementById('dashWorkspace')?.ariaBusy,
                        sessions:document.querySelectorAll('[data-session-key]').length,
                        error:!!document.querySelector('#meterError:not([hidden]), .sync-error')
                    })"#, |status| eprintln!("Dashboard check {status}"));
                }
            });
        })
        ` + marker))
execFileSync('cargo', [
  'build', '--locked', '--manifest-path', join(host, 'Cargo.toml'), '--target-dir', target,
  '--bin', 'TokenMeter', '--features', 'tauri/custom-protocol',
], { stdio: 'inherit' })
// 两个空白用户分别核对近期和跨日的请求，切换到全部时间后都应显示 100 Token。
for (const [label, age] of [['current', 120_000], ['prior', 36 * 3600_000]]) {
  await launch(join(target, 'debug/TokenMeter'), label, async (_pid, wait, settings) => {
    await wait('session, settings, trends and calendar', () => settings().dashboard?.stage === '2d')
    await wait('motion write', () => settings().reduce_motion === 'off')
    console.log('Native macOS usage, session, source settings, trends and preference writes verified', label)
  }, age)
}
