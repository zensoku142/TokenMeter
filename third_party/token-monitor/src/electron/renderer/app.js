'use strict';

// Client identity — ids, labels and display order — comes from the shared
// catalog (loaded as a script before this file). Destructured to the bare
// names the call sites below already use.
const {
  CLIENT_LABELS: clientLabels,
  KNOWN_CLIENT_LIST: KNOWN_CLIENTS
} = window.TokenMonitorClientCatalog;
// Limits provider identity comes from its own shared catalog, bound here rather
// than at its first use below because the icon tables are derived from it.
const { LIMIT_PROVIDER_CATALOG: LIMIT_PROVIDERS, LIMIT_PROVIDER_IDS } = window.TokenMonitorLimitProviders;
const limitAccountPanelsApi = window.TokenMonitorLimitAccountPanels;
const limitUsageItemsApi = window.TokenMonitorLimitUsageItems;
const accountShellApi = window.TokenMonitorAccountShell;
const accountProfileRequests = accountShellApi.createRequestGuard();
const accountProfileStatuses = accountShellApi.createRequestGuard();
const accountProfileSaves = accountShellApi.createBusyGuard();
const accountShellErrors = Object.create(null);
const accountShellErrorTones = Object.create(null);
let syncContentForm = null;

function setAccountShellError(id, message, tone = 'error') {
  accountShellErrors[id] = message || '';
  accountShellErrorTones[id] = tone;
  renderAccountShellError(id);
}

function renderAccountShellError(id) {
  accountShellApi.render({
    error: document.getElementById(`${id}ErrorMessage`),
    errorText: accountShellErrors[id] || '',
    errorTone: accountShellErrorTones[id] || 'error'
  });
}
const { clientColors, modelColors, limitProviderBrandColor } = window.TokenMonitorUsageCharts;
const motionPreferenceApi = window.TokenMonitorMotionPreference;
const tokenNumberAnimationApi = window.TokenMonitorTokenNumberAnimation;
const windowsGlassApi = window.TokenMonitorWindowsGlass;
const windowsBackdropApi = window.TokenMonitorWindowsBackdropMode;
const macBackdropApi = window.TokenMonitorMacBackdropMode;
const glassRenderingApi = window.TokenMonitorGlassRendering;
const fontSettingsApi = window.TokenMonitorFontSettings;
const wslStatusPresentationApi = window.TokenMonitorWslStatusPresentation;
const statsRenderSchedulerApi = window.TokenMonitorStatsRenderScheduler;
const tokenRateApi = window.TokenMonitorTokenRate;
const { tokenRatePerSecond, tokenBurnPerMinute } = tokenRateApi;
const reducedMotionMedia = window.matchMedia?.('(prefers-reduced-motion: reduce)');
const vendorPresentationApi = window.TokenMonitorVendorPresentation;
// Limits can also show marks that have no vendor colour of their own.
const clientsWithIcon = new Set(vendorPresentationApi.VENDOR_IDS);
const limitMarksWithIcon = new Set(vendorPresentationApi.MARK_IDS);

// Modes whose device list is shared with other machines; only these can remove one.
const SHARED_SYNC_MODES = new Set(['client', 'host', 'icloud']);

function osIconFor(platform) {
  const prefix = String(platform || '').toLowerCase().split('-')[0];
  if (prefix === 'darwin') return 'apple';
  if (prefix === 'win32') return 'windows';
  if (prefix === 'linux' || prefix === 'freebsd' || prefix === 'openbsd') return 'linux';
  return null;
}

function homeLimitIcon(key) {
  if (state.settings?.showToolIcons !== true) return { kind: 'dot' };
  return limitMarksWithIcon.has(key)
    ? { kind: 'icon', iconClass: `row-icon-${key} limit-icon` }
    : { kind: 'dot' };
}

const LIMIT_PROVIDER_ACCOUNT_NODES = {
  codex: { group: 'codexAccountGroup', status: 'codexAccountStatus' },
  opencode: { group: 'opencodeCookieGroup', status: 'opencodeCookieStatus' },
  cursor: { group: 'cursorAccountGroup', status: 'cursorAccountStatus' },
  antigravity: { group: 'antigravityAccountGroup', status: 'antigravityAccountStatus' },
  mimo: { group: 'mimoAccountGroup', status: 'mimoAccountStatus' },
  workbuddy: { group: 'workbuddyAccountGroup', status: 'workbuddyAccountStatus' },
  // The only header still summarising this device; the others count every device's accounts.
  minimax: { group: 'minimaxAccountGroup', status: 'minimaxStatus', localSummary: true },
  thirdparty: { group: 'thirdpartyAccountGroup', status: 'thirdpartyStatus' }
};
const TRAY_ICON_VARIANTS = [
  { id: 'claude-brand', label: 'Claude', after: 'claude' },
  { id: 'chatgpt', label: 'ChatGPT', after: 'codex' }
];
// The ids the tray has artwork for. Providers are derived for the same reason as
// above and had drifted from it: Alibaba Cloud was added to the mark set but not
// here, so the picker previewed its logo from the svg while the tray itself,
// which draws only what deliverTrayProviderIcons rasterized, fell back to "A".
const trayIconProviderIds = new Set([
  ...clientsWithIcon,
  ...LIMIT_PROVIDER_IDS,
  ...TRAY_ICON_VARIANTS.map((provider) => provider.id)
]);
const TRAY_ICON_PROVIDERS = [
  ...KNOWN_CLIENTS.flatMap((provider) => [
    provider,
    ...TRAY_ICON_VARIANTS.filter((variant) => variant.after === provider.id)
  ]),
  ...LIMIT_PROVIDERS
]
  .filter((provider, index, providers) => (
    trayIconProviderIds.has(provider.id)
    && providers.findIndex((entry) => entry.id === provider.id) === index
  ));
const DEFAULT_LIMIT_PROVIDER_ORDER = LIMIT_PROVIDERS.map((provider) => provider.id).join(',');
const limitProviderOrderApi = window.TokenMonitorLimitProviderOrder;
const limitProviderPresentationApi = window.TokenMonitorLimitProviderPresentation;
const codexAccountControlApi = window.TokenMonitorCodexAccountControl;

function limitProviderColor(providerId) {
  const module = state.pluginCatalog?.limits?.modules?.find(module => module.id === providerId);
  if (module) return window.TokenMonitorPluginViews.presentationColor(module.presentation, clientColors);
  if (providerId === 'factory') return clientColors.droid;
  return limitProviderBrandColor(providerId);
}
const limitResetMotionApi = window.TokenMonitorLimitResetMotion;
const homeLimitMotion = window.TokenMonitorHomeLimitMotion.createHomeLimitMotion({
  motion: limitResetMotionApi,
  resetEasing: window.TokenMonitorLimitResetAnimator.EASING,
  numbers: tokenNumberAnimationApi,
  numberMode: () => tokenNumberAnimationApi.normalize(state.settings?.tokenNumberAnimation),
  prefersReducedMotion: () => prefersReducedMotion(),
  formatPercent: (value) => formatPercent(value)
});
const appUpdatePresentationApi = window.TokenMonitorAppUpdatePresentation;
const accountIdentityApi = window.TokenMonitorAccountIdentity;
const clientStatusPresentationApi = window.TokenMonitorClientStatusPresentation;
const clientHealthPresentationApi = window.TokenMonitorClientHealthPresentation;
const clientSourceCacheApi = window.TokenMonitorClientSourceCache;
const clientRescanStateApi = window.TokenMonitorClientRescanState;
const serviceStatusPresentationApi = window.TokenMonitorServiceStatusPresentation;
const qoderDisplayApi = window.TokenMonitorQoderDisplay;
const settingsListFilterApi = window.TokenMonitorSettingsListFilter;
const verticalDragSortApi = window.TokenMonitorVerticalDragSort;
const rowDragControllerApi = window.TokenMonitorRowDragController;
const homeOverviewApi = window.TokenMonitorHomeOverview;
const fixedPeriodRangesApi = window.TokenMonitorFixedPeriodRanges;
const hubBuildPresentationApi = window.TokenMonitorHubBuildPresentation;
const syncDevicePanelApi = window.TokenMonitorSyncDevicePanel;
const { limitFillPercent, limitModeSuffix } = window.TokenMonitorLimitDisplayMode;
const i18n = window.TokenMonitorI18n;
const currencyApi = window.TokenMonitorCurrency;
const compactTokenApi = window.TokenMonitorCompactTokens;
const trayLayoutApi = window.TokenMonitorTrayLayout;
const deviceBreakdownApi = window.TokenMonitorDeviceBreakdown;
const deviceIconsApi = window.TokenMonitorDeviceIcons;
const usageAttributionRowsApi = window.TokenMonitorUsageAttributionRows;
const windowShortcutApi = window.TokenMonitorWindowShortcut;
const LIMIT_REFRESH_OPTIONS = [60000, 120000, 300000, 900000, 1800000];
const WINDOW_BEHAVIOR_VALUES = ['floating', 'normal', 'desktop'];
const WINDOW_BEHAVIOR_ICONS = { floating: '⇧', normal: '○', desktop: '⇩' };
const LIMIT_CAPABILITY_TAG_KEYS = {
  CLI: 'settings.limits.sources.cli',
  OAuth: 'settings.limits.sources.oauth',
  Auto: 'settings.limits.capability.auto',
  'OAuth/CLI': 'settings.limits.capability.oauthCli',
  'OAuth/App/CLI': 'settings.limits.capability.oauthAppCli',
  'CLI RPC': 'settings.limits.capability.cliRpc',
  'CLI/Web': 'settings.limits.capability.cliWeb',
  'Manual login': 'settings.limits.capability.manualLogin',
  Web: 'settings.limits.capability.web',
  'Web/API': 'settings.limits.capability.webApi',
  'API/Web': 'settings.limits.capability.apiWeb',
  'App/CLI must be open': 'settings.limits.capability.appMustBeOpen',
  RPC: 'settings.limits.capability.rpc',
  'Local/Zen': 'settings.limits.capability.localZen',
  'Pay-as-you-go': 'settings.limits.capability.payg',
  Subscription: 'settings.limits.capability.subscription',
  'Token Plan': 'settings.limits.capability.tokenPlan',
  'Coding Plan': 'settings.limits.capability.codingPlan',
  Relay: 'settings.limits.capability.relay',
  'API key': 'settings.limits.capability.apiKey',
  Environment: 'settings.limits.sources.env',
  Local: 'settings.limits.sources.file',
  'Desktop app': 'settings.limits.sources.desktop',
  'AK/SK': 'settings.limits.capability.akSk',
  'GitHub OAuth': 'settings.limits.capability.githubOAuth',
  API: 'settings.limits.capability.api',
  'Add API key': 'settings.limits.status.addApiKey',
  'Update API key': 'settings.limits.status.updateApiKey',
  'Add credential': 'settings.limits.status.addCredential',
  'Update credential': 'settings.limits.status.updateCredential',
  Live: 'settings.limits.status.live',
  Linked: 'settings.limits.status.linked',
  'Sign in': 'settings.limits.status.signIn',
  'Open app or CLI': 'settings.limits.status.openApp',
  'No synced data': 'settings.limits.status.noSyncedData',
  Stale: 'settings.limits.status.stale',
  Disabled: 'settings.limits.status.disabled',
  'Sign in again': 'settings.limits.status.signInAgain',
  'Run grok login': 'settings.limits.status.runGrokLogin',
  'Run kiro-cli login': 'settings.limits.status.runKiroLogin',
  'Run hermes auth add nous': 'settings.limits.status.runHermesAuth',
  'Open Hermes': 'settings.limits.status.openHermes',
  'Check arkcli login and plan': 'settings.limits.status.checkArkcliSetup',
  'Install Muse Code': 'settings.limits.status.installMuseCode',
  'Run muse login': 'settings.limits.status.runMuseLogin',
  'Open Cline': 'settings.limits.status.openCline',
  'Re-login': 'settings.limits.status.relogin',
  Limited: 'settings.limits.status.limited',
  'Usage API limited': 'settings.limits.status.usageApiLimited',
  Unavailable: 'settings.limits.status.unavailable',
  'Not set up': 'settings.limits.status.notSetUp',
  Error: 'settings.limits.status.error'
};
const deviceAccent = '#73bdf5';
const deviceStaleColor = '#8c97a7';
const viewPeriodValues = new Set(fixedPeriodRangesApi.PERIOD_TAB_OPTIONS);
const pluginViewsApi = window.TokenMonitorPluginViews;
const pluginPlacementsApi = window.TokenMonitorPluginPlacements;
// Assigned in the Plugins block below; read lazily by Home, tray and settings.
let pluginViewHost = null;
let pluginContent = null;
let mainPluginContentRestoreBreakdown = null;
let pluginMainPages = null;
function pluginPageOptions() { return window.TokenMonitorPluginMainPages?.entries(state.pluginCatalog) || []; }
let pluginApi = null;
let pluginSettingsPanel = null;
let pluginUpdateCount = 0;
const TOKEN_MONITOR_REPOSITORY_URL = 'https://github.com/Javis603/token-monitor';
const TOKEN_MONITOR_ISSUES_URL = `${TOKEN_MONITOR_REPOSITORY_URL}/issues/new/choose`;
const TOKEN_MONITOR_WEBSITE_URL = 'https://javis-ai.com/token-monitor/';
const TOKEN_MONITOR_WSL_SQLITE_GUIDE_URL = `${TOKEN_MONITOR_REPOSITORY_URL}/blob/main/docs/wsl-sqlite-setup.md`;
const SETTINGS_SECTION_IDS = ['general', 'main', 'window', 'appearance', 'tools', 'limits', 'sync', 'plugins'];
const REFRESH_BUTTON_FEEDBACK_MS = 700;
const LIVE_TOKEN_RATE_ACTIVE_MS = 8000;
const LIVE_TOKEN_RATE_CLEAR_MS = 3 * 60 * 1000;
const CODEX_PENDING_ACTIVE_GRACE_MS = 30000;
const initialFloatingBubble = window.__TOKEN_MONITOR_INITIAL_FLOATING_BUBBLE__ || { collapsed: false, side: null };
const initialViewState = window.__TOKEN_MONITOR_INITIAL_VIEW_STATE__ || {};

function normalizeInitialViewValue(value, allowed, fallback) {
  const raw = String(value || '').trim();
  return allowed.has(raw) ? raw : fallback;
}

const state = { period: normalizeInitialViewValue(initialViewState.period, viewPeriodValues, 'today'), appUpdate: null, breakdown: 'home', limitDetailTooltipHasOpened: false, settings: null, windowVisible: new URLSearchParams(window.location.search).get('windowHidden') !== '1', stats: null, homeLimitProvidersOpen: false, limitProviderSettingsExpanded: '', clientHealthExpanded: '', clientSources: clientSourceCacheApi.createClientSourceCache(), clientSourcesKey: '', clientSourcesRequest: 0, refreshTimer: null, refreshBusy: false, refreshFeedbackTimer: null, currentTotal: 0, streamConnected: false, streamFailure: null, mode: 'idle', appInfo: null, systemDarkUi: false, tokscaleStatus: null, hubInfo: null, hubBuildStatus: null, cursorAccount: { status: null, error: '' }, cursorAccountExpanded: false, codexAccountExpanded: false, codexAccountError: '', codexSignInBusy: false, codexSignInFlowId: '', codexLoginUrl: '', codexLoginStatus: '', codexLoginOutput: '', codexWorkspaceChoices: [], codexWorkspaceId: '', codexActiveAccount: null, codexPendingActiveAccount: null, codexPendingActiveAccountUntil: 0, codexPendingActiveAccountTimer: null, claudeAccountExpanded: false, claudePendingCheckSince: 0, opencodeProfileCount: 0, opencodeCookieExpanded: false, thirdPartyProfileCount: 0, thirdPartyAccountExpanded: false, deepseekAccountExpanded: false, deepseekPendingCheckSince: 0, minimaxAccountExpanded: false, factoryAccountExpanded: false, factoryPendingCheckSince: 0, clineAccountExpanded: false, clinePendingCheckSince: 0, zaiAccountExpanded: false, zaiPendingCheckSince: 0, zaiteamAccountExpanded: false, zaiteamPendingCheckSince: 0, volcengineAccountExpanded: false, volcenginePendingCheckSince: 0, qoderAccountExpanded: false, qoderPendingCheckSince: 0, kimiAccountExpanded: false, kimiPendingCheckSince: 0, ollamaAccountExpanded: false, ollamaPendingCheckSince: 0, mimoAccountExpanded: false, mimoAccountError: '', antigravityAccountExpanded: false, antigravityAccountError: '', antigravitySignInBusy: false, antigravityQuotaSourcePending: '', workbuddyAccountExpanded: false, workbuddyAccountError: '', workbuddySignInBusy: false, workbuddyCancelBusy: false, workbuddyMutationBusy: false, workbuddyLoginAttempt: 0, workbuddyLoginStatusKey: '', workbuddyAccountsRevision: 0, floatingBubble: initialFloatingBubble, suppressInitialNumberAnimation: window.__TOKEN_MONITOR_SUPPRESS_INITIAL_NUMBER_ANIMATION__ === true, recordingWindowShortcut: false, windowShortcutInvalid: false, toolSearchQuery: '', limitProviderSearchQuery: '', accountPanelMessages: {} };
state.devinAccountExpanded = false;
state.devinPendingCheckSince = 0;
state.icloudStatus = null;
state.repositoryStars = null;
state.zedAccountExpanded = false;
state.zedPendingCheckSince = 0;
state.codexResetForecast = null;
state.codexResetForecastBusy = false;
state.codexResetForecastRequestedAt = 0;
state.codexResetForecastRetryTimer = null;
state.untrackedWithData = [];
state.untrackedWithDataProbed = null;
state.untrackedWithDataPathsKey = '';
state.untrackedWithDataRequest = 0;
state.clientRescans = clientRescanStateApi.createClientRescanState({
  onChange: (clientId) => {
    if (state.clientHealthExpanded === clientId || (state.clientHealthExpanded === 'qoder' && qoderDisplayApi.isQoder(clientId))) refillOpenClientHealthPanel();
  }
});
state.toolPreferenceRenderSignature = '';
state.toolPreferenceDetailSignature = '';
state.toolPreferenceSourceSignature = '';
state.customScanPathErrors = new Map();
state.limitProviderRenderSignature = '';
state.limitPanelRenderSignature = '';
state.settingsPushRevision = 0;
state.limitProviderSelectionRevision = 0;
state.pendingLimitProviderSelection = null;
state.homeAccountKey = '';
state.homeShowAll = false;
state.appUpdateNotesPresentedVersion = '';
state.periodMotionActive = false;
state.animateBarsFromZero = false;
state.periodMenuOpen = false;
state.settingsSections = Object.fromEntries(SETTINGS_SECTION_IDS.map((id) => [id, false]));
// Mirrors defaultSettings(): Linux keeps denser glass because it has no system blur.
const defaultAppearance = { glassOpacity: /\bLinux\b/.test(navigator.userAgent) ? 68 : 35, glassBlur: 0, backgroundImageOpacity: 28, zoomFactor: 1, systemGlass: true, windowsBackdrop: 'acrylic', macBackdrop: 'vibrancy', reduceMotion: 'system', tokenNumberAnimation: 'roll', showLiveDot: true, showToolIcons: true, titleIconOnly: true, showCompactTotalTokens: false, showLiveTokenRate: false, liveTokenRateScope: 'all', compactTokenUnits: 'western', settingsInTitlebar: false };
const nativeGlassTintSettings = [['macGlassTint', 'liquid-glass'], ['macClearGlassTint', 'liquid-glass-clear']];
let nativeMaterialState = glassRenderingApi.normalizeNativeMaterialState();
let nativeMaterialRevision = 0;
let appearancePreview = {};
const appearanceColorPicker = window.TokenMonitorAppearanceColorPicker.create({ document, window, t });
window.tokenMonitor.setColorPicker(appearanceColorPicker);
// Writes still in flight. Main applies the native material before it broadcasts
// the saved settings, so a material push landing in between must not repaint
// the appearance controls from the settings that write is replacing.
const pendingSettingsPatches = new Set();
const els = {
  liveTokenRateCard: document.getElementById('liveTokenRateCard'),
  liveTokenRateCardBody: document.getElementById('liveTokenRateCardBody'),
  shell: document.querySelector('.shell'), status: document.getElementById('status'), liveDot: document.getElementById('liveDot'), tokenRateReveal: document.getElementById('tokenRateReveal'), liveTokenRate: document.getElementById('liveTokenRate'), liveTokenRateValue: document.getElementById('liveTokenRateValue'), totalTokens: document.getElementById('totalTokens'), totalTokensCompact: document.getElementById('totalTokensCompact'), cost: document.getElementById('cost'), homePanel: document.getElementById('homePanel'), viewSwitcher: document.getElementById('viewSwitcher'), pinButton: document.getElementById('pinButton'), utilityActions: document.getElementById('utilityActions'), settingsButton: document.getElementById('settingsButton'), settingsPanel: document.getElementById('settingsPanel'), languageInput: document.getElementById('languageInput'), currencyInput: document.getElementById('currencyInput'), currencyRateRow: document.getElementById('currencyRateRow'), currencyRateModeAuto: document.getElementById('currencyRateModeAuto'), currencyRateModeManual: document.getElementById('currencyRateModeManual'), currencyRateManualField: document.getElementById('currencyRateManualField'), currencyRateOverrideInput: document.getElementById('currencyRateOverrideInput'), currencyRateStatus: document.getElementById('currencyRateStatus'), hubUrlInput: document.getElementById('hubUrlInput'), secretInput: document.getElementById('secretInput'), deviceIdInput: document.getElementById('deviceIdInput'), limitProviderCheckboxes: document.getElementById('limitProviderCheckboxes'), limitsRefreshInput: document.getElementById('limitsRefreshInput'), showLimitSourceInput: document.getElementById('showLimitSourceInput'), maskLimitAccountEmailsInput: document.getElementById('maskLimitAccountEmailsInput'), showLimitUsedInputs: Array.from(document.querySelectorAll('input[name="showLimitUsed"]')), liveDotInput: document.getElementById('liveDotInput'), toolIconsInput: document.getElementById('toolIconsInput'), floatingBubbleInput: document.getElementById('floatingBubbleInput'), floatingBubbleTriggerInputs: Array.from(document.querySelectorAll('input[name="floatingBubbleTrigger"]')), floatingBubbleTriggerRow: document.getElementById('floatingBubbleTriggerRow'), floatingBubbleContentInput: document.getElementById('floatingBubbleContentInput'), floatingBubbleContentRow: document.getElementById('floatingBubbleContentRow'), floatingBubbleComposer: document.getElementById('floatingBubbleComposer'), floatingBubbleContent: document.getElementById('floatingBubbleContent'), discordRpcInput: document.getElementById('discordRpcInput'), windowBehaviorInput: document.getElementById('windowBehaviorInput'), keepAboveTaskbarInput: document.getElementById('keepAboveTaskbarInput'), keepAboveTaskbarRow: document.getElementById('keepAboveTaskbarRow'), showTrayIconInput: document.getElementById('showTrayIconInput'), showTrayProviderBadgeInput: document.getElementById('showTrayProviderBadgeInput'), hideAppIconInput: document.getElementById('hideAppIconInput'), hideAppIconRow: document.getElementById('hideAppIconRow'), hideAppIconOptions: document.getElementById('hideAppIconOptions'), trayModeInput: document.getElementById('trayModeInput'), trayContentInput: document.getElementById('trayContentInput'), trayComposer: document.getElementById('trayComposer'), windowToggleShortcutValue: document.getElementById('windowToggleShortcutValue'), windowToggleShortcutClearButton: document.getElementById('windowToggleShortcutClearButton'), windowToggleShortcutNote: document.getElementById('windowToggleShortcutNote'), glassInput: document.getElementById('glassInput'), blurInput: document.getElementById('blurInput'), zoomInput: document.getElementById('zoomInput'), resetGlassButton: document.getElementById('resetGlassButton'), resetDepthButton: document.getElementById('resetDepthButton'), resetZoomButton: document.getElementById('resetZoomButton'), saveSettingsButton: document.getElementById('saveSettingsButton'), clientDisplayList: document.getElementById('clientDisplayList'), wslScanInput: document.getElementById('wslScanInput'), wslScanRow: document.getElementById('wslScanRow'), wslPanel: document.getElementById('wslPanel'), openConfigButton: document.getElementById('openConfigButton'), exportAutoInput: document.getElementById('exportAutoInput'), exportAutoDetails: document.getElementById('exportAutoDetails'), exportAutoStatus: document.getElementById('exportAutoStatus'), exportDirLabel: document.getElementById('exportDirLabel'), exportPickDirButton: document.getElementById('exportPickDirButton'), exportIntervalInput: document.getElementById('exportIntervalInput'), exportNowButton: document.getElementById('exportNowButton'), refreshButton: document.getElementById('refreshButton'), minButton: document.getElementById('minButton'), closeButton: document.getElementById('closeButton'), floatingBubbleTab: document.getElementById('floatingBubbleTab'),
};
Object.assign(els, {
  glassInputNote: document.getElementById('glassInputNote'),
  blurInputNote: document.getElementById('blurInputNote'),
  backgroundImageOpacityRow: document.getElementById('backgroundImageOpacityRow'),
  backgroundImageOpacityInput: document.getElementById('backgroundImageOpacityInput'),
  resetBackgroundImageOpacityButton: document.getElementById('resetBackgroundImageOpacityButton'),
  monthPeriodMenu: document.getElementById('monthPeriodMenu'),
  monthPeriodTab: document.getElementById('monthPeriodTab'),
  periodMonthModeInput: document.getElementById('periodMonthModeInput')
});
Object.assign(els, {
  appTitleMark: document.querySelector('.app-title-mark'),
  systemGlassInputs: Array.from(document.querySelectorAll('input[name="systemGlassOption"]')),
  floatingBubbleOptions: document.getElementById('floatingBubbleOptions'),
  notchFeature: document.getElementById('notchFeature'),
  notchInput: document.getElementById('notchInput'),
  notchOptions: document.getElementById('notchOptions'),
  notchStyleInput: document.getElementById('notchStyleInput'),
  notchShapeInputs: Array.from(document.querySelectorAll('input[name="notchShape"]')),
  notchSummaryModeInput: document.getElementById('notchSummaryModeInput'),
  notchSummaryInput: document.getElementById('notchSummaryInput'),
  notchWarnColorsInput: document.getElementById('notchWarnColorsInput'),
  notchComposer: document.getElementById('notchComposer'),
  notchComposerDetails: document.getElementById('notchComposerDetails'),
  notchItemsComposer: document.getElementById('notchItemsComposer'),
  notchRunningIndicatorInput: document.getElementById('notchRunningIndicatorInput'),
  notchRunningIndicatorRow: document.getElementById('notchRunningIndicatorRow'),
  notchHapticInput: document.getElementById('notchHapticInput'),
  notchHoverActionInputs: Array.from(document.querySelectorAll('input[name="notchHoverAction"]')),
  notchHoverDelayInput: document.getElementById('notchHoverDelayInput'),
  notchHoverDelayRow: document.getElementById('notchHoverDelayRow'),
  notchSwipeGesturesInput: document.getElementById('notchSwipeGesturesInput'),
  resetNotchHoverDelayButton: document.getElementById('resetNotchHoverDelayButton'),
  notchProgressiveBlurInput: document.getElementById('notchProgressiveBlurInput'),
  notchHideSummaryInFullScreenInput: document.getElementById('notchHideSummaryInFullScreenInput'),
  notchSizeInputs: Array.from(document.querySelectorAll('input[name="notchSize"]')),
  notchCustomScaleInput: document.getElementById('notchCustomScaleInput'),
  notchCustomScaleRow: document.getElementById('notchCustomScaleRow'),
  notchMoreOptionsGroup: document.getElementById('notchMoreOptionsGroup'),
  notchMoreOptionsToggle: document.getElementById('notchMoreOptionsToggle'),
  notchMoreOptionsDetails: document.getElementById('notchMoreOptionsDetails'),
  edgeDockComposerRow: document.getElementById('edgeDockComposerRow'),
  edgeDockFeature: document.getElementById('edgeDockFeature'),
  edgeDockInput: document.getElementById('edgeDockInput'),
  edgeDockAllDisplaysInput: document.getElementById('edgeDockAllDisplaysInput'),
  edgeDockOptions: document.getElementById('edgeDockOptions'),
  edgeDockMoreOptionsGroup: document.getElementById('edgeDockMoreOptionsGroup'),
  edgeDockMoreOptionsToggle: document.getElementById('edgeDockMoreOptionsToggle'),
  edgeDockMoreOptionsDetails: document.getElementById('edgeDockMoreOptionsDetails'),
  edgeDockSideInputs: Array.from(document.querySelectorAll('input[name="edgeDockSide"]')),
  edgeDockModeInputs: Array.from(document.querySelectorAll('input[name="edgeDockMode"]')),
  edgeDockTriggerRangeRow: document.getElementById('edgeDockTriggerRangeRow'),
  edgeDockTriggerRangeInputs: Array.from(document.querySelectorAll('input[name="edgeDockTriggerRange"]')),
  edgeDockBubbleSizeInputs: Array.from(document.querySelectorAll('input[name="edgeDockBubbleSize"]')),
  edgeDockBubbleCustomScaleRow: document.getElementById('edgeDockBubbleCustomScaleRow'),
  edgeDockBubbleCustomScaleInput: document.getElementById('edgeDockBubbleCustomScaleInput'),
  edgeDockSizeInputs: Array.from(document.querySelectorAll('input[name="edgeDockSize"]')),
  edgeDockCustomScaleRow: document.getElementById('edgeDockCustomScaleRow'),
  edgeDockCustomScaleInput: document.getElementById('edgeDockCustomScaleInput'),
  edgeDockHapticRow: document.getElementById('edgeDockHapticRow'),
  edgeDockHapticInput: document.getElementById('edgeDockHapticInput'),
  edgeDockWarnColorsInput: document.getElementById('edgeDockWarnColorsInput'),
  edgeDockHistoryOpenModeInput: document.getElementById('edgeDockHistoryOpenModeInput'),
  edgeDockRunningIndicatorInput: document.getElementById('edgeDockRunningIndicatorInput'),
  edgeDockMacBackdropRow: document.getElementById('edgeDockMacBackdropRow'),
  edgeDockMacBackdropInput: document.getElementById('edgeDockMacBackdropInput'),
  edgeDockWindowsBackdropRow: document.getElementById('edgeDockWindowsBackdropRow'),
  edgeDockWindowsBackdropInput: document.getElementById('edgeDockWindowsBackdropInput'),
  edgeDockComposer: document.getElementById('edgeDockComposer'),
  trayIconOptions: document.getElementById('trayIconOptions'),
  trayOptions: document.getElementById('trayOptions'),
  hubModeOptions: document.getElementById('hubModeOptions'),
  icloudModeOption: document.querySelector('#hubModeOptions option[value="icloud"]'),
  icloudFields: document.getElementById('icloudFields'),
  icloudStatus: document.getElementById('icloudStatus'),
  icloudRootStatus: document.getElementById('icloudRootStatus'),
  hubBuildStatus: document.getElementById('hubBuildStatus'),
  hubClientFields: document.getElementById('hubClientFields'),
  syncConnectionEditor: document.getElementById('syncConnectionEditor'),
  hubProfileSelect: document.getElementById('hubProfileSelect'),
  hubProfilePicker: document.getElementById('hubProfilePicker'),
  hubProfileRemove: document.getElementById('hubProfileRemove'),
  hubProfileNameInput: document.getElementById('hubProfileNameInput'),
  syncConnectionIdentity: document.getElementById('syncConnectionIdentity'),
  syncConnectionEndpoint: document.getElementById('syncConnectionEndpoint'),
  syncConnectionEdit: document.getElementById('syncConnectionEdit'),
  syncConnectionCancel: document.getElementById('syncConnectionCancel'),
  syncConnectionSaveError: document.getElementById('syncConnectionSaveError'),
  syncDeviceSettings: document.getElementById('syncDeviceSettings'),
  deviceIconInput: document.getElementById('deviceIconInput'),
  deviceIconLocalRow: document.getElementById('deviceIconLocalRow'),
  syncUploadIntervalRow: document.getElementById('syncUploadIntervalRow'),
  hubHostFields: document.getElementById('hubHostFields'),
  hubPortInput: document.getElementById('hubPortInput'),
  hubHttpsSection: document.getElementById('hubHttpsSection'),
  hubHttpsToggle: document.getElementById('hubHttpsToggle'),
  hubHttpsSummary: document.getElementById('hubHttpsSummary'),
  hubHttpsBody: document.getElementById('hubHttpsBody'),
  hubHttpsUrlInput: document.getElementById('hubHttpsUrlInput'),
  hubLegacyHostNote: document.getElementById('hubLegacyHostNote'),
  hubSecretInput: document.getElementById('hubSecretInput'),
  hubSecretCopyButton: document.getElementById('hubSecretCopyButton'),
  hubSecretRegenButton: document.getElementById('hubSecretRegenButton'),
  secretPasteButton: document.getElementById('secretPasteButton'),
  hubStatusRow: document.getElementById('hubStatusRow'),
  syncDevicePanel: document.getElementById('syncDevicePanel'),
  syncMap: document.getElementById('syncMap'),
  syncPanelConnection: document.getElementById('syncPanelConnection'),
  syncPanelSignal: document.getElementById('syncPanelSignal'),
  syncPanelState: document.getElementById('syncPanelState'),
  syncPanelDetail: document.getElementById('syncPanelDetail'),
  syncPanelUpload: document.getElementById('syncPanelUpload'),
  syncPanelBuild: document.getElementById('syncPanelBuild'),
  syncPanelCount: document.getElementById('syncPanelCount'),
  syncDeviceList: document.getElementById('syncDeviceList'),
  hubAddressList: document.getElementById('hubAddressList'),
  syncUploadIntervalInput: document.getElementById('syncUploadIntervalInput'),
  collectionCadenceInput: document.getElementById('collectionCadenceInput'),
  reduceMotionInputs: Array.from(document.querySelectorAll('input[name="reduceMotionOption"]')),
  windowsBackdropRow: document.getElementById('windowsBackdropRow'),
  windowsBackdropInput: document.getElementById('windowsBackdropInput'),
  windowsBackdropNote: document.getElementById('windowsBackdropNote'),
  macBackdropRow: document.getElementById('macBackdropRow'),
  macBackdropInput: document.getElementById('macBackdropInput'),
  glassOpacityRow: document.getElementById('glassOpacityRow'),
  macGlassTintRow: document.getElementById('macGlassTintRow'),
  macGlassTintInput: document.getElementById('macGlassTintInput'),
  macGlassTintReset: document.getElementById('macGlassTintReset'),
  macClearGlassTintRow: document.getElementById('macClearGlassTintRow'),
  macClearGlassTintInput: document.getElementById('macClearGlassTintInput'),
  macClearGlassTintReset: document.getElementById('macClearGlassTintReset'),
  startupGroup: document.getElementById('startupGroup'),
  startAtLoginInput: document.getElementById('startAtLoginInput'),
  startupNote: document.getElementById('startupNote'),
  replayOnboardingButton: document.getElementById('replayOnboardingButton'),
  advancedSettingsGroup: document.getElementById('advancedSettingsGroup'),
  advancedSettingsToggle: document.getElementById('advancedSettingsToggle'),
  advancedSettingsDetails: document.getElementById('advancedSettingsDetails'),
  tokscaleGroup: document.getElementById('tokscaleGroup'),
  tokscaleInstalled: document.getElementById('tokscaleInstalled'),
  tokscaleBundledBuild: document.getElementById('tokscaleBundledBuild'),
  tokscaleBundledBuildRow: document.getElementById('tokscaleBundledBuildRow'),
  openTokscaleLinkButton: document.getElementById('openTokscaleLinkButton'),
  aboutVersion: document.getElementById('aboutVersion'),
  aboutStarCount: document.getElementById('aboutStarCount'),
  aboutStarCountValue: document.getElementById('aboutStarCountValue'),
  openRepositoryButton: document.getElementById('openRepositoryButton'),
  openWebsiteButton: document.getElementById('openWebsiteButton'),
  reportIssueButton: document.getElementById('reportIssueButton'),
  appUpdatePill: document.getElementById('appUpdatePill'),
  appUpdatePillAction: document.getElementById('appUpdatePillAction'),
  appUpdatePillProgress: document.getElementById('appUpdatePillProgress'),
  appUpdatePopover: document.getElementById('appUpdatePopover'),
  appUpdatePopoverTitle: document.getElementById('appUpdatePopoverTitle'),
  appUpdatePopoverSubtitle: document.getElementById('appUpdatePopoverSubtitle'),
  appUpdatePopoverBody: document.getElementById('appUpdatePopoverBody'),
  appUpdatePopoverDismiss: document.getElementById('appUpdatePopoverDismiss'),
  appUpdateInstalled: document.getElementById('appUpdateInstalled'),
  appUpdateCheckedAt: document.getElementById('appUpdateCheckedAt'),
  automaticAppUpdatesRow: document.getElementById('automaticAppUpdatesRow'),
  automaticAppUpdatesInput: document.getElementById('automaticAppUpdatesInput'),
  automaticAppUpdatesNote: document.getElementById('automaticAppUpdatesNote'),
  proxyUrlInput: document.getElementById('proxyUrlInput'),
  noProxyInput: document.getElementById('noProxyInput'),
  networkProxySource: document.getElementById('networkProxySource'),
  proxyUrlError: document.getElementById('proxyUrlError'),
  appUpdateLatest: document.getElementById('appUpdateLatest'),
  appUpdateCheckButton: document.getElementById('appUpdateCheckButton'),
  appUpdateViewReleaseButton: document.getElementById('appUpdateViewReleaseButton'),
  appUpdateNotes: document.getElementById('appUpdateNotes'),
  appUpdateNotesToggle: document.getElementById('appUpdateNotesToggle'),
  appUpdateNotesDetails: document.getElementById('appUpdateNotesDetails'),
  appUpdateNotesTitle: document.getElementById('appUpdateNotesTitle'),
  appUpdateNotesBody: document.getElementById('appUpdateNotesBody'),
  appUpdateMessage: document.getElementById('appUpdateMessage'),
  titleIconInput: document.getElementById('titleIconInput'),
  tokenNumberAnimationInput: document.getElementById('tokenNumberAnimationInput'),
  showCompactTotalTokensInput: document.getElementById('showCompactTotalTokensInput'),
  showLiveTokenRateInput: document.getElementById('showLiveTokenRateInput'),
  liveTokenRateScopeRow: document.getElementById('liveTokenRateScopeRow'),
  liveTokenRateScopeInput: document.getElementById('liveTokenRateScopeInput'),
  compactTokenUnitsRow: document.getElementById('compactTokenUnitsRow'),
  compactTokenUnitsInput: document.getElementById('compactTokenUnitsInput'),
  swapSettingsRefreshInput: document.getElementById('swapSettingsRefreshInput'),
  clientDisplaySearchInput: document.getElementById('clientDisplaySearchInput'),
  limitProviderSearchInput: document.getElementById('limitProviderSearchInput'),
  mainViewInspector: document.getElementById('mainViewInspector'),
  syncSettingsSummary: document.getElementById('syncSettingsSummary'),
  toolsSettingsSummary: document.getElementById('toolsSettingsSummary'),
  limitsSettingsSummary: document.getElementById('limitsSettingsSummary'),
  generalSettingsSummary: document.getElementById('generalSettingsSummary'),
  mainSettingsSummary: document.getElementById('mainSettingsSummary'),
  windowSettingsSummary: document.getElementById('windowSettingsSummary'),
  appearanceSettingsSummary: document.getElementById('appearanceSettingsSummary'),
  pluginsSettingsSummary: document.getElementById('pluginsSettingsSummary'),
  backgroundImageStatus: document.getElementById('backgroundImageStatus'),
  chooseBackgroundImageButton: document.getElementById('chooseBackgroundImageButton'),
  clearBackgroundImageButton: document.getElementById('clearBackgroundImageButton'),
  themePresetChips: document.getElementById('themePresetChips'),
  themeColorGrid: document.getElementById('themeColorGrid'),
  themeCodeInput: document.getElementById('themeCodeInput'),
  applyThemeCodeButton: document.getElementById('applyThemeCodeButton'),
  copyThemeCodeButton: document.getElementById('copyThemeCodeButton'),
  themeCodeStatus: document.getElementById('themeCodeStatus'),
  appearanceLegacyGroup: document.getElementById('appearanceLegacyGroup'),
  appearanceLegacyToggle: document.getElementById('appearanceLegacyToggle'),
  appearanceLegacyDetails: document.getElementById('appearanceLegacyDetails'),
  themeAdvancedGroup: document.getElementById('themeAdvancedGroup'),
  themeAdvancedToggle: document.getElementById('themeAdvancedToggle'),
  themeAdvancedDetails: document.getElementById('themeAdvancedDetails'),
  textSizeInput: document.getElementById('textSizeInput'),
  interfaceFontPreset: document.getElementById('interfaceFontPreset'),
  interfaceFontInput: document.getElementById('interfaceFontInput'),
  interfaceFontCustomRow: document.getElementById('interfaceFontCustomRow'),
  interfaceFontPreview: document.getElementById('interfaceFontPreview'),
  displayFontPreset: document.getElementById('displayFontPreset'),
  displayFontInput: document.getElementById('displayFontInput'),
  displayFontCustomRow: document.getElementById('displayFontCustomRow'),
  displayFontPreview: document.getElementById('displayFontPreview'),
  resetInterfaceFontButton: document.getElementById('resetInterfaceFontButton'),
  resetDisplayFontButton: document.getElementById('resetDisplayFontButton'),
  themeVendorGroup: document.getElementById('themeVendorGroup'),
  themeVendorToggle: document.getElementById('themeVendorToggle'),
  themeVendorDetails: document.getElementById('themeVendorDetails'),
  vendorColorList: document.getElementById('vendorColorList'),
  resetThemeColorsButton: document.getElementById('resetThemeColorsButton'),
  resetVendorColorsButton: document.getElementById('resetVendorColorsButton'),
});

const SYNC_MODE_DESCRIPTIONS = {
  local: 'settings.sync.localOnlyDesc',
  client: 'settings.sync.connectHubDesc',
  host: 'settings.sync.hostHubDesc',
  icloud: 'settings.sync.icloudDesc'
};
const SYNC_MODE_ICON_PATHS = {
  local: ['M5 4h14v12H5z', 'M2 20h20l-3-4H5z'],
  client: ['M10 13a5 5 0 0 0 7 .5l3-3a5 5 0 0 0-7-7l-2 2', 'M14 11a5 5 0 0 0-7-.5l-3 3a5 5 0 0 0 7 7l2-2'],
  host: ['M4 3h16v7H4z', 'M4 14h16v7H4z', 'M7 6.5h.01M7 17.5h.01', 'M11 6.5h6M11 17.5h6'],
  icloud: ['M7 18H6a4 4 0 1 1 .7-7.9A6 6 0 0 1 18 8a5 5 0 0 1 0 10H7']
};
const syncModeIcons = Object.fromEntries(Object.entries(SYNC_MODE_ICON_PATHS).map(([mode, paths]) => [mode, (doc) => {
  const svg = doc.createElementNS('http://www.w3.org/2000/svg', 'svg');
  for (const [name, value] of Object.entries({ viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', 'stroke-width': '1.6', 'stroke-linecap': 'round', 'stroke-linejoin': 'round' })) {
    svg.setAttribute(name, value);
  }
  for (const d of paths) {
    const path = doc.createElementNS('http://www.w3.org/2000/svg', 'path');
    path.setAttribute('d', d);
    svg.append(path);
  }
  return svg;
}]));
const syncModeSelect = window.TokenMonitorSelectControl?.enhance(els.hubModeOptions, {
  getOptionMeta: option => ({ description: t(SYNC_MODE_DESCRIPTIONS[option.value]), icon: syncModeIcons[option.value] })
});
window.addEventListener('pagehide', () => syncModeSelect?.destroy(), { once: true });
for (const slot of document.querySelectorAll('[data-sync-icon]')) slot.replaceChildren(syncModeIcons[slot.dataset.syncIcon](document));
window.addEventListener('pagehide', () => {
  for (const select of document.querySelectorAll('.device-icon-select, #deviceIconInput')) deviceIconsApi.destroyDeviceIconSelect(select);
}, { once: true });

document.addEventListener('pointerup', releaseTokenRateBoost);
document.addEventListener('pointercancel', cancelTokenRateBoost);

function preferredLanguages() {
  return navigator.languages?.length ? navigator.languages : [navigator.language || 'en'];
}

function currentLanguage() {
  return i18n.normalizeLanguage(state.settings?.language || 'auto');
}

function currentLocale() {
  return i18n.resolveLocale(state.settings?.locale || currentLanguage(), preferredLanguages());
}

function supportsLocalizedCompactTokenUnits(locale) {
  return compactTokenApi.supportsLocalizedCompactTokenUnits(locale);
}

function effectiveCompactTokenUnits() {
  return compactTokenApi.effectiveCompactTokenUnits(state.settings?.compactTokenUnits, currentLocale());
}

function compactTokenDisplayOptions() {
  return { ...(state.settings || {}), locale: currentLocale() };
}

function t(key, params) {
  return i18n.translate(currentLocale(), key, params, state.appInfo?.platform);
}

const codexAccountControl = codexAccountControlApi.createCodexAccountControl({
  document,
  requestAnimationFrame,
  translate: t,
  switchAccount: (accountId) => window.tokenMonitor.codex.switchSystemAccount(accountId),
  requestRender: () => {
    renderHomeIfVisible();
    renderCodexAccounts();
    renderSettingsSummaries();
  },
  onSwitchSuccess: (result) => {
    state.settings.codexManagedAccounts = result.accounts || state.settings.codexManagedAccounts || [];
    applyCodexOptimisticActiveAccount(result.activeAccount);
  },
  onPostSwitchError: (error) => {
    console.log(`[codex] post-switch update failed: ${error?.message || error}`);
  }
});

window.TokenMonitorContentBlur.create({ document, window, root: els.shell });

const diagnosticsPanel = window.TokenMonitorDiagnosticsPanel?.createDiagnosticsPanel({
  api: window.tokenMonitor,
  translate: t,
  getLocale: currentLocale
});

function translatedLimitCapabilityTag(label) {
  const key = LIMIT_CAPABILITY_TAG_KEYS[label];
  return key ? t(key) : label;
}

function translatedLimitProviderTag(tagInfo) {
  if (tagInfo?.key) return t(tagInfo.key, tagInfo.values);
  return translatedLimitCapabilityTag(tagInfo?.label || '');
}

function applySettingsTranslations() {
  if (els.languageInput) els.languageInput.value = currentLanguage();
  i18n.applyTranslations(document, currentLocale(), state.appInfo?.platform);
  if (els.settingsPanel.dataset.page) updateSettingsPageTitle();
  setThirdPartyAdapterFields();
  diagnosticsPanel?.render();
  renderAboutStars();
}

let displaySettings = null;

function applySettingsSectionDom(id, open) {
  if (id === 'sync' && !open) { syncModeSelect?.close(); syncContentForm?.closeHelp(); }
  if (id === 'appearance' && !open) appearanceColorPicker.close();
  if (id === 'window' && !open) { stopWindowShortcutRecording(); displaySettings?.close?.(); }
  const toggle = document.querySelector(`[data-settings-section="${id}"]`);
  const details = document.getElementById(`${id}SettingsDetails`);
  const group = toggle?.closest('.settings-collapsible-group');
  if (details) accountShellApi.setDisclosureBody(toggle, details, open);
  group?.classList.toggle('expanded', open);
}

function setSettingsSectionExpanded(section, expanded) {
  const id = String(section || '').trim();
  if (!SETTINGS_SECTION_IDS.includes(id)) return;
  const next = Boolean(expanded);
  if (next) {
    for (const other of SETTINGS_SECTION_IDS) {
      if (other === id || !state.settingsSections[other]) continue;
      state.settingsSections[other] = false;
      applySettingsSectionDom(other, false);
    }
  }
  state.settingsSections[id] = next;
  applySettingsSectionDom(id, next);
  if (id === 'sync' && next) void syncContentForm?.refresh();
  if (id === 'general' && next) void refreshAboutStars();
  if (id === 'plugins' && next) void pluginSettingsPanel?.refresh().then(renderSettingsSummaries);
  if (id === 'tools' && next) loadUntrackedClientsWithData();
}

const SETTINGS_SCROLL_KEYS = new Set(['ArrowUp', 'ArrowDown', 'PageUp', 'PageDown', 'Home', 'End', ' ', 'Tab']);
let settingsScrollInteractionRevision = 0;
let preservingSettingsPanelScroll = false;
let settingsMenuScroll = 0;
const settingsPageBack = document.getElementById('settingsPageBack');
const settingsPageTitle = document.getElementById('settingsPageTitle');

function noteSettingsInteraction() {
  settingsScrollInteractionRevision += 1;
}

function noteSettingsKeydown(event) {
  if (SETTINGS_SCROLL_KEYS.has(event.key)) noteSettingsInteraction();
}

function updateSettingsPageTitle() {
  const heading = els.settingsPanel.querySelector('.settings-collapsible-group.expanded .settings-section-heading');
  settingsPageTitle.textContent = heading?.textContent.trim() || '';
}

// 保留原表单节点和事件，只切换当前页。页面切换后旧的滚动恢复回调不能覆盖新位置。
function showSettingsSection(section) {
  const panel = els.settingsPanel;
  const previous = panel.dataset.page;
  if (previous === section) return;
  const toggle = document.querySelector('[data-settings-section="' + (section || previous) + '"]');
  if (!toggle) return;
  settingsScrollInteractionRevision += 1;
  if (section) {
    if (!previous) settingsMenuScroll = panel.scrollTop;
    panel.dataset.page = section;
    panel.setAttribute('aria-labelledby', 'settingsPageTitle');
    setSettingsSectionExpanded(section, true);
    updateSettingsPageTitle();
    panel.scrollTop = 0;
    settingsPageBack.focus({ preventScroll: true });
  } else {
    setSettingsSectionExpanded(previous, false);
    delete panel.dataset.page;
    panel.removeAttribute('aria-labelledby');
    settingsPageTitle.textContent = '';
    panel.scrollTop = settingsMenuScroll;
    toggle.focus({ preventScroll: true });
  }
}

function setupSettingsSections() {
  for (const toggle of document.querySelectorAll('[data-settings-section]')) {
    const section = toggle.dataset.settingsSection;
    toggle.removeAttribute('aria-expanded');
    toggle.addEventListener('click', () => showSettingsSection(section));
    setSettingsSectionExpanded(section, false);
  }
  settingsPageBack.addEventListener('click', () => showSettingsSection());
  window.addEventListener('keydown', event => {
    if (event.key !== 'Escape' || event.isComposing || event.defaultPrevented || !isSettingsPanelOpen()) return;
    // 管理子页、选择器和弹出菜单先处理返回，单次 Esc 只退出一层。
    if (document.querySelector('.meter-heading, dialog[open], :popover-open')) return;
    event.preventDefault();
    if (els.settingsPanel.dataset.page) showSettingsSection();
    else els.settingsButton.click();
  });
  els.settingsPanel?.addEventListener('pointerdown', noteSettingsInteraction, { passive: true });
  els.settingsPanel?.addEventListener('wheel', noteSettingsInteraction, { passive: true });
  els.settingsPanel?.addEventListener('keydown', noteSettingsKeydown);
}

function refreshIntervalLabel(value) {
  const ms = Number(value) || 300000;
  const minutes = Math.max(1, Math.round(ms / 60000));
  return t('settings.summary.minutes', { minutes });
}

// Adaptive is a scheduling policy rather than a duration, so the summary names
// it instead of printing the fixed interval the user would return to.
function limitsRefreshSummaryLabel(settings) {
  return settings.limitsRefreshMode === 'adaptive'
    ? t('settings.limits.refreshAdaptive')
    : refreshIntervalLabel(settings.limitsRefreshMs);
}

function settingsSectionSummary(section) {
  if (!state.settings) return '';
  if (section === 'plugins') {
    const plugins = state.pluginCatalog?.plugins || [];
    const summary = state.settings.pluginsEnabled === false ? t('settings.summary.off') : plugins.length
      ? t('settings.summary.plugins', { active: plugins.filter((plugin) => plugin.status === 'active').length, total: plugins.length }) : '';
    return [summary, pluginUpdateCount ? t('plugins.catalog.updatesAvailable', { count: pluginUpdateCount }) : ''].filter(Boolean).join(' · ');
  }
  if (section === 'sync') {
    const modeKeys = { host: 'settings.sync.hostHub', client: 'settings.sync.connectHub', icloud: 'settings.sync.icloud' };
    const label = t(modeKeys[state.settings.hubMode] || 'settings.sync.localOnly');
    const devices = SHARED_SYNC_MODES.has(state.settings.hubMode) && state.mode === 'sync' ? state.stats?.devices : null;
    if (!Array.isArray(devices) || devices.length === 0) return label;
    const online = devices.filter((device) => device?.stale !== true).length;
    return `${label} · ${t('settings.sync.panel.onlineCount', { online, total: devices.length })}`;
  }
  if (section === 'tools') {
    const counts = clientHealthPresentationApi.clientHealthCountsForTracked(
      localClientHealth(),
      enabledClientSet()
    );
    if (counts) return t('settings.summary.toolsHealth', counts);
    return t('settings.tools.group.tracked', { count: enabledClientSet().size });
  }
  if (section === 'limits') {
    return t('settings.summary.limits', {
      enabled: enabledLimitProviderSet().size,
      refresh: limitsRefreshSummaryLabel(state.settings)
    });
  }
  if (section === 'main') return '';
  if (section === 'window') {
    const behavior = WINDOW_BEHAVIOR_VALUES.includes(state.settings.windowBehavior) ? state.settings.windowBehavior : 'floating';
    return t(`settings.windowBehavior.${behavior}`);
  }
  if (section === 'appearance') {
    return appearanceSummary();
  }
  if (section === 'general') {
    // What is in effect, so the collapsed row answers "is it on?" without opening.
    const autoUpdate = appUpdatePresentationApi.automaticAppUpdateControlState({
      preferenceEnabled: state.settings.automaticAppUpdates,
      updateState: state.appUpdate
    }).checked;
    const active = [
      state.appInfo?.loginItemSupported && state.settings.startAtLogin ? t('settings.startup.startAtLogin') : '',
      autoUpdate ? t('settings.summary.autoUpdate') : '',
      String(state.settings.proxyUrl || '').trim() ? t('settings.summary.proxy') : ''
    ].filter(Boolean);
    if (active.length) return active.join(' · ');
    return state.appInfo?.version ? `v${state.appInfo.version}` : '';
  }
  return '';
}

function renderSettingsSummaries() {
  if (!isSettingsSurfaceVisible()) return;
  for (const section of SETTINGS_SECTION_IDS) {
    const el = els[`${section}SettingsSummary`];
    if (!el) continue;
    const summary = settingsSectionSummary(section);
    if (el.textContent !== summary) el.textContent = summary;
  }
}

function formatNumber(value) { return Math.round(Number(value || 0)).toLocaleString('en-US'); }
function formatCompact(value, unitSystem, locale) {
  return compactTokenApi.formatCompactTokens(
    value,
    unitSystem === undefined ? effectiveCompactTokenUnits() : unitSystem,
    locale === undefined ? currentLocale() : locale
  );
}
function updateTotalCompact(value) {
  if (!els.totalTokensCompact) return;
  const num = Math.round(Number(value || 0));
  const unitSystem = effectiveCompactTokenUnits();
  const threshold = compactTokenApi.compactTokenUnitThreshold(unitSystem, currentLocale());
  if (state.settings?.showCompactTotalTokens !== true || Math.abs(num) < threshold) {
    hideTotalCompact();
  } else {
    els.totalTokensCompact.textContent = `≈ ${formatCompact(num, unitSystem, currentLocale())}`;
    els.totalTokensCompact.classList.remove('hidden');
  }
  fitTotalNumber();
}
function hideTotalCompact() {
  if (!els.totalTokensCompact) return;
  els.totalTokensCompact.textContent = '';
  els.totalTokensCompact.classList.add('hidden');
}
function currentTokenRateValue() {
  const period = state.stats?.periods?.[state.period];
  const burn = state.settings?.tokenRateMode === 'burn';
  return {
    burn,
    mode: burn ? 'burn' : 'speed',
    rate: burn ? tokenBurnPerMinute(period) : tokenRatePerSecond(period)
  };
}
const tokenRateBoost = tokenRateApi.createTokenRateBoostController({
  readValue: currentTokenRateValue,
  canStart: () => els.shell?.classList.contains('title-icon-only') || els.shell?.classList.contains('title-collapsed'),
  prefersReducedMotion,
  onChange: renderTitleTokenRate
});
let widgetLiveRate = { sample: null, history: [] };
let liveTokenRateRenderPending = false;
const displayLiveTokenRateTrackers = new Map();
const displayLiveTokenRateContexts = new Map();
let displayLiveTokenRateExpiryTimer = null;
let liveTokenRateAnimationTimer = null;
let liveTokenRateRenderedRevision = 0;

function effectiveLiveTokenRateScope() {
  const hubMode = state.settings?.hubMode;
  const syncMode = tokenRateApi.isSharedSyncMode(hubMode);
  return syncMode && state.settings?.liveTokenRateScope !== 'device' ? 'all' : 'device';
}

function displayLiveTokenRateItems() {
  return trayLayoutApi.liveTokenRateItemsForSurfaces([
    {
      enabled: state.settings?.showTrayIcon !== false,
      content: state.settings?.trayContent,
      layout: state.settings?.trayCustomLayout
    },
    {
      enabled: state.settings?.floatingBubbleEnabled === true,
      content: state.settings?.floatingBubbleContent,
      layout: state.settings?.floatingBubbleCustomLayout
    },
    {
      enabled: state.appInfo?.platform === 'darwin' && state.settings?.notchEnabled === true && state.settings?.notchSummaryMode === 'custom',
      content: 'custom',
      layout: state.settings?.notchCustomLayout
    }
  ]);
}

function effectiveDisplayLiveTokenRateScope(scope) {
  const hubMode = state.settings?.hubMode;
  const syncMode = tokenRateApi.isSharedSyncMode(hubMode);
  return syncMode && scope === 'all' ? 'all' : 'device';
}

function clearDisplayLiveTokenRateExpiryTimer() {
  if (displayLiveTokenRateExpiryTimer) clearTimeout(displayLiveTokenRateExpiryTimer);
  displayLiveTokenRateExpiryTimer = null;
}

function scheduleDisplayLiveTokenRateExpiry() {
  clearDisplayLiveTokenRateExpiryTimer();
  const expiries = [...displayLiveTokenRateTrackers.values()]
    .map((tracker) => tracker.nextExpiryAt())
    .filter((value) => Number.isFinite(value));
  if (!expiries.length) return;
  displayLiveTokenRateExpiryTimer = setTimeout(() => {
    displayLiveTokenRateExpiryTimer = null;
    void maybeUpdateBarsIcon({ refreshComposers: false });
    renderFloatingBubbleContent();
    if (isSettingsSurfaceVisible()) refreshTrayComposers();
    scheduleDisplayLiveTokenRateExpiry();
  }, Math.max(0, Math.min(...expiries) - Date.now()) + 10);
}

function resetDisplayLiveTokenRateTracking() {
  displayLiveTokenRateTrackers.clear();
  displayLiveTokenRateContexts.clear();
  clearDisplayLiveTokenRateExpiryTimer();
}

function observeDisplayLiveTokenRates(stats) {
  const items = displayLiveTokenRateItems();
  if (!items.length) {
    resetDisplayLiveTokenRateTracking();
    return false;
  }

  const scopes = new Set(items.map((item) => effectiveDisplayLiveTokenRateScope(item.rateScope)));
  let changed = false;
  for (const scope of scopes) {
    const selection = tokenRateApi.selectLiveTokenRatePeriods(
      stats,
      state.settings?.deviceId,
      state.settings?.hubMode,
      scope
    );
    const context = [
      state.mode,
      state.settings?.hubMode || '',
      state.settings?.hubUrl || '',
      state.settings?.deviceId || '',
      state.settings?.clients || '',
      scope,
      selection.source
    ].join('|');
    let tracker = displayLiveTokenRateTrackers.get(scope);
    if (!tracker) {
      tracker = tokenRateApi.createLiveTokenRateGroupTracker({
        now: () => Date.now(),
        activeMs: LIVE_TOKEN_RATE_ACTIVE_MS,
        clearMs: LIVE_TOKEN_RATE_CLEAR_MS
      });
      displayLiveTokenRateTrackers.set(scope, tracker);
    }
    if (displayLiveTokenRateContexts.get(scope) !== context) {
      displayLiveTokenRateContexts.set(scope, context);
      tracker.reset(selection.entries);
      changed = true;
    } else {
      changed = tracker.observe(selection.entries).changed || changed;
    }
  }
  for (const scope of [...displayLiveTokenRateTrackers.keys()]) {
    if (scopes.has(scope)) continue;
    displayLiveTokenRateTrackers.delete(scope);
    displayLiveTokenRateContexts.delete(scope);
    changed = true;
  }
  scheduleDisplayLiveTokenRateExpiry();
  return changed;
}

function displayLiveTokenRateSamples() {
  const device = displayLiveTokenRateTrackers.get('device')?.getSample() || null;
  const all = effectiveDisplayLiveTokenRateScope('all') === 'all'
    ? displayLiveTokenRateTrackers.get('all')?.getSample() || null
    : device;
  return { all, device };
}

function formatLiveTokenRate(value) {
  const rate = Math.max(0, Number(value) || 0);
  if (rate > 0 && rate < 0.1) return '<0.1';
  if (rate > 0 && rate < 1) {
    return rate.toLocaleString(currentLocale(), { maximumFractionDigits: 1 });
  }
  return formatCompact(rate, effectiveCompactTokenUnits(), currentLocale());
}

function bindLiveTokenRateCard(button, card, body, prepareCard) {
  let pointerInteraction = false;
  const matches = selector => button.matches(selector) || card.matches(selector);
  const open = () => {
    if (card.matches(':popover-open')) return;
    prepareCard();
    card.showPopover();
  };
  const dismiss = () => {
    if (card.contains(button.ownerDocument.activeElement)) button.focus({ preventScroll: true });
    card.hidePopover();
  };
  const closeOutside = ({ relatedTarget, type }) => {
    if (relatedTarget instanceof Node && (button.contains(relatedTarget) || card.contains(relatedTarget))) return;
    const keepOpen = type === 'pointerleave'
      ? !pointerInteraction && matches(':focus-visible, :has(:focus-visible)')
      : matches(':hover');
    if (keepOpen) return;
    if (type === 'pointerleave') dismiss();
    else card.hidePopover();
  };
  const onKeyDown = event => {
    pointerInteraction = false;
    if (!card.matches(':popover-open')) return;
    if (body.scrollHeight <= body.clientHeight) return;
    const offsets = { ArrowUp: -24, ArrowDown: 24, PageUp: -body.clientHeight, PageDown: body.clientHeight };
    const offset = offsets[event.key];
    if (typeof offset !== 'number') return;
    event.preventDefault();
    body.scrollTop += offset;
  };
  button.addEventListener('pointerenter', open);
  button.addEventListener('focusin', () => {
    pointerInteraction = false;
    open();
  });
  const onPointerDown = () => { pointerInteraction = true; };
  // Hover can open the card while a different control owns keyboard focus.
  button.ownerDocument.addEventListener('keydown', event => {
    if (event.key !== 'Escape' || event.isComposing || !card.matches(':popover-open')) return;
    dismiss();
  }, true);
  for (const target of [button, card]) {
    target.addEventListener('pointerdown', onPointerDown);
    target.addEventListener('pointerleave', closeOutside);
    target.addEventListener('focusout', closeOutside);
    target.addEventListener('keydown', onKeyDown);
  }
}

function renderLiveTokenRate(openingCard = false) {
  liveTokenRateRenderPending = isRendererWindowHidden();
  if (liveTokenRateRenderPending) return;
  if (!els.liveTokenRate || !els.liveTokenRateValue) return;
  const enabled = state.settings?.showLiveTokenRate === true;
  els.liveTokenRate.classList.toggle('hidden', !enabled);
  syncLiveTokenRateFooterState();
  if (!enabled) return;

  const burn = state.settings?.tokenRateMode === 'burn';
  const { sample, history } = widgetLiveRate;
  const mode = burn ? 'burn' : 'speed';
  const cardApi = window.TokenMonitorLiveRateCard;
  const details = cardApi.describe({ t, locale: currentLocale(), compactUnits: effectiveCompactTokenUnits(), sample, mode });
  if (openingCard || els.liveTokenRateCard.matches(':popover-open')) {
    const body = els.liveTokenRateCardBody;
    const scrollTop = openingCard ? 0 : body.scrollTop;
    const next = body.ownerDocument.createElement('div');
    const { figure, title } = cardApi.render(next, {
      t, details, history, resolve: rendererDom.resolve, opening: openingCard, animate: !prefersReducedMotion()
    });
    title.id = 'liveTokenRateCardTitle';
    window.TokenMonitorPressActivation.activateOnPress(figure, toggleTokenRateMode);
    rendererDom.reconcileChildren(body, [...next.childNodes]);
    body.scrollTop = scrollTop;
  }
  const { reading, secondary, entries } = details;
  const idle = !sample || sample.idle === true;
  els.liveTokenRateValue.textContent = reading;
  els.liveTokenRate.dataset.mode = mode;
  els.liveTokenRate.classList.toggle('is-idle', idle);
  if (idle) els.liveTokenRate.classList.remove('is-fresh');
  const scope = t(effectiveLiveTokenRateScope() === 'all'
    ? 'settings.appearance.liveTokenRateScopeAll'
    : 'settings.appearance.liveTokenRateScopeDevice');
  const labelKey = idle && sample
    ? (burn ? 'home.liveTokenRate.burnIdleTitle' : 'home.liveTokenRate.speedIdleTitle')
    : (burn ? 'home.liveTokenRate.burnTitle' : 'home.liveTokenRate.speedTitle');
  const label = t(labelKey, { value: reading, scope });
  els.liveTokenRate.setAttribute('aria-label', [label, secondary, ...entries.map((entry) =>
    Array.isArray(entry) ? entry.join(': ') : entry.full)].filter(Boolean).join(', '));

  if (!sample) liveTokenRateRenderedRevision = 0;
  if (!idle && sample.revision !== liveTokenRateRenderedRevision) {
    liveTokenRateRenderedRevision = sample.revision;
    els.liveTokenRate.classList.remove('is-fresh');
    void els.liveTokenRate.offsetWidth;
    els.liveTokenRate.classList.add('is-fresh');
    if (liveTokenRateAnimationTimer) clearTimeout(liveTokenRateAnimationTimer);
    liveTokenRateAnimationTimer = setTimeout(() => {
      liveTokenRateAnimationTimer = null;
      els.liveTokenRate?.classList.remove('is-fresh');
    }, 650);
  }
}

function syncLiveTokenRateFooterState() {
  const footer = els.liveTokenRate?.closest('.footer');
  if (!footer) return;
  const enabled = state.settings?.showLiveTokenRate === true;
  const obscured = !els.appUpdatePill?.classList.contains('hidden');
  footer.classList.toggle('live-token-rate-enabled', enabled);
  footer.classList.toggle('live-token-rate-obscured', enabled && obscured);
  els.liveTokenRate.tabIndex = enabled && !obscured ? 0 : -1;
  els.liveTokenRate.setAttribute('aria-hidden', String(!enabled || obscured));
  if (!enabled || obscured) els.liveTokenRateCard?.hidePopover();
}

function tokenRateText(rate, burn) {
  // formatCompact rounds, so a sub-0.5 rate would render as a bare "0". Treat that as no
  // data and stay hidden rather than claim a zero pace.
  return Math.round(rate) > 0
    ? t(burn ? 'home.tokenRateBurn' : 'home.tokenRate', {
      value: formatCompact(rate, effectiveCompactTokenUnits(), currentLocale())
    })
    : '';
}
function renderTitleTokenRate() {
  if (!els.tokenRateReveal) return;
  tokenRateBoost.refresh();
  const { burn, rate } = currentTokenRateValue();
  const boost = tokenRateBoost.getSnapshot();
  const displayRate = boost ? boost.displayRate : rate;
  const text = tokenRateText(displayRate, boost ? boost.mode === 'burn' : burn);
  els.tokenRateReveal.textContent = text;
  els.tokenRateReveal.classList.toggle('has-value', Boolean(text));
  els.tokenRateReveal.classList.toggle('boosting', boost?.phase === 'boosting');
  els.tokenRateReveal.classList.toggle('settling', boost?.phase === 'settling');
}
function renderTokenRate() {
  renderTitleTokenRate();
  renderLiveTokenRate();
}
function startTokenRateBoost(event) {
  if (!tokenRateBoost.start(event)) return;
  try { event.currentTarget?.setPointerCapture?.(event.pointerId); } catch (_) {}
}
function releaseTokenRateBoost(event) {
  tokenRateBoost.release(event);
}
function cancelTokenRateBoost(event, options) {
  tokenRateBoost.cancel(event, options);
}
function suppressTokenRateClickAfterHold(event) {
  if (!tokenRateBoost.consumeClick()) return;
  event.stopImmediatePropagation();
}
// The title mark is the only pixel of the reveal that can take a click: a drag region does
// not deliver mouse events, so this control and its hover target are the same no-drag island.
//
// The title affordance is deliberately pointer-only, and the mark stays a non-focusable
// aria-hidden span. The persistent footer reading is the separate keyboard-accessible path.
// A focusable
// control here is worse than no keyboard path: the window assigns focus to a control when it
// is shown, and Chromium then derives :focus-visible from that activation rather than from
// any click, so the reveal reopens with a focus ring on a window the user just summoned with
// the pointer nowhere near the title. Visibility cancellation keeps transient state from
// surviving a hide/show, but it does not make this hover-only reading a useful keyboard control.
// Short clicks still switch the reading; a sustained pointer hold is the transient boost affordance.
function toggleTokenRateMode() {
  // A mode switch during settling would relabel the old reading with the new unit. End the
  // transient state first; the next render then starts from the selected framing's real rate.
  tokenRateBoost.cancel(undefined, { suppressClick: false });
  const next = state.settings?.tokenRateMode === 'burn' ? 'speed' : 'burn';
  // Repaint before the settings round trip. saveSettings re-syncs the entire settings form,
  // which is orders of magnitude heavier than this label and would make the switch lag.
  if (state.settings) state.settings.tokenRateMode = next;
  renderTokenRate();
  // Repaint again if the write failed: saveSettings re-reads settings from the main process on
  // rejection, so state has already reverted to the persisted framing while the label is still
  // showing the one the click asked for. Without this the label stays wrong until some later
  // tick silently flips it back.
  saveSettings({ tokenRateMode: next }).catch(() => renderTokenRate());
}
// Scale the exact total to fit the width it is actually given instead of clipping
// it to an ellipsis. The compact chip (when shown) is flex:0 0 auto and claims its
// width first, so the number's clientWidth is its allotted box while scrollWidth is
// its natural width; the ratio is how far the font must shrink to stay whole.
function totalNumberFontScale(availableWidth, naturalWidth, minScale = 0.5) {
  if (!(naturalWidth > 0) || !(availableWidth > 0)) return 1;
  return Math.min(1, Math.max(minScale, availableWidth / naturalWidth));
}
function fitTotalNumber() {
  const el = els.totalTokens;
  if (!el) return;
  el.style.fontSize = '';
  const base = parseFloat(getComputedStyle(el).fontSize);
  if (!(base > 0)) return;
  const scale = totalNumberFontScale(el.clientWidth, el.scrollWidth);
  if (scale < 1) el.style.fontSize = `${Math.floor(base * scale)}px`;
}
function currentCurrency() { return currencyApi.normalizeCurrency(state.settings?.currency); }
function formatCost(value, unpricedTokens) {
  return usageAttributionRowsApi.usageCostLabel(value, unpricedTokens,
    (cost) => currencyApi.formatCurrencyFromUsd(cost, currentCurrency()), formatNumber, t('usage.unpricedTokens'));
}
function setTotalCost(cost, unpricedTokens, available = true, host = els.cost) {
  let label = host.querySelector('.usage-cost-value');
  if (!label) {
    label = document.createElement('span');
    label.className = 'usage-cost-value';
    host.replaceChildren(label);
  }
  const hasUnpriced = available && unpricedTokens > 0;
  host.classList.toggle('has-unpriced', hasUnpriced);
  label.textContent = available
    ? (cost === null || (hasUnpriced && !(cost > 0)) ? '—' : formatCost(cost)) : '';
  let info = host.querySelector('.usage-cost-info');
  if (!info && hasUnpriced) {
    info = document.createElement('span');
    info.className = 'usage-cost-info';
    host.append(info);
  }
  if (!info) return;
  info.hidden = !hasUnpriced;
  limitWindowsView.setDetailTooltip(info, hasUnpriced
    ? [{ full: t('usage.excludedFromCost', { tokens: formatNumber(unpricedTokens) }) }]
    : null, { centered: true });
}
function applyEffectiveCurrencyRates() {
  if (state.settings?.currencyRatesEffective) currencyApi.configureRates(state.settings.currencyRatesEffective);
}
function formatRate(value) {
  const num = Number(value);
  if (!Number.isFinite(num)) return '';
  return String(Number(num.toFixed(num >= 1 ? 2 : 4)));   // trim noise: 31.6749… -> 31.67
}
function currencyRateMode(code) {
  const override = Number(state.settings?.currencyRates?.[code]);
  return Number.isFinite(override) && override > 0 ? 'manual' : 'auto';
}
function syncCurrencyRateControls() {
  const code = currentCurrency();
  if (!els.currencyRateRow) return;
  if (code === 'USD') { els.currencyRateRow.classList.add('hidden'); return; }
  els.currencyRateRow.classList.remove('hidden');
  const mode = currencyRateMode(code);
  if (els.currencyRateModeAuto) els.currencyRateModeAuto.checked = mode === 'auto';
  if (els.currencyRateModeManual) els.currencyRateModeManual.checked = mode === 'manual';
  const eff = Number(state.settings?.currencyRatesEffective?.[code]);
  if (mode === 'manual') {
    els.currencyRateManualField?.classList.remove('hidden');
    if (els.currencyRateStatus) els.currencyRateStatus.textContent = '';
    // Don't clobber the field while the user is typing in it.
    if (els.currencyRateOverrideInput && document.activeElement !== els.currencyRateOverrideInput) {
      els.currencyRateOverrideInput.value = formatRate(eff);
    }
  } else {
    els.currencyRateManualField?.classList.add('hidden');
    if (els.currencyRateStatus) {
      const info = state.settings?.currencyRateInfo;
      if (!Number.isFinite(eff)) els.currencyRateStatus.textContent = '';
      else if (info?.source) els.currencyRateStatus.textContent = t('settings.currency.rateLive', { rate: formatRate(eff), date: (info.date || '').slice(5) });
      else els.currencyRateStatus.textContent = t('settings.currency.rateDefault', { rate: formatRate(eff) });
    }
  }
}
function formatTime(value) { const date = value ? new Date(value) : new Date(); return Number.isNaN(date.getTime()) ? '--:--:--' : date.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' }); }
function formatPercent(value) { return Number.isFinite(Number(value)) ? `${Math.round(Number(value))}%` : '--'; }
// The quota-boundary wording lives beside the reset arithmetic it reads, so the
// edge dock renders the same line from the same function rather than its own.
const formatLimitBoundary = limitProviderPresentationApi.limitBoundaryText;
const formatDuration = limitProviderPresentationApi.limitDurationText;
function versionText(value) {
  return value ? `v${value}` : 'unknown';
}
// The release-note card under the footer update button. It opens on hover the
// way a tooltip does, because the button's own press is the update action.
const APP_UPDATE_CARD_OPEN_DELAY_MS = 250;
const APP_UPDATE_CARD_CLOSE_DELAY_MS = 150;
let appUpdateCardOpenTimer = 0;
let appUpdateCardCloseTimer = 0;
let suppressAppUpdateCardFocusOpen = false;

function setAppUpdatePillDisclosure(available) {
  const action = els.appUpdatePillAction;
  if (available) {
    action.setAttribute('aria-haspopup', 'dialog');
    action.setAttribute('aria-controls', 'appUpdatePopover');
    action.setAttribute('aria-expanded', String(els.appUpdatePopover.matches(':popover-open')));
    return;
  }
  action.removeAttribute('aria-haspopup');
  action.removeAttribute('aria-controls');
  action.removeAttribute('aria-expanded');
}
function appUpdatePillStatus(s, mode) {
  if (s.installStarting) return 'installing';
  // A download starts with a fresh provider check, reported as `checking`.
  if (s.installPhase === 'downloading' || (s.installPhase === 'checking' && s.installBusy)) return 'downloading';
  if (mode === 'install') return 'downloaded';
  if (mode === 'release') return 'release';
  return 'available';
}
function appUpdateDownloadPercent(s) {
  return s?.installPhase === 'downloading' && Number.isFinite(s.installProgress)
    ? Math.max(0, Math.min(100, Math.round(s.installProgress)))
    : 0;
}
function appUpdatePillLabel(status, percent) {
  if (status === 'downloading') return t('settings.appUpdate.downloading', { percent });
  if (status === 'downloaded') return t('settings.appUpdate.restart');
  if (status === 'installing') return t('settings.appUpdate.installStarting');
  if (status === 'release') return t('settings.appUpdate.viewRelease');
  return t('settings.appUpdate.download');
}
function renderAppUpdatePill() {
  const s = state.appUpdate;
  const pill = els.appUpdatePill;
  if (!pill) return;
  const action = els.appUpdatePillAction;
  const mode = appUpdatePresentationApi.appUpdateActionMode(s);
  const version = s?.latest?.version || s?.installVersion || '';
  if (!s || !mode || !version || !s.showUpdateNotice) {
    pill.classList.add('hidden');
    hideAppUpdatePopover();
    action.removeAttribute('aria-label');
    action.removeAttribute('aria-disabled');
    setAppUpdatePillDisclosure(false);
    syncLiveTokenRateFooterState();
    return;
  }
  const status = appUpdatePillStatus(s, mode);
  const percent = appUpdateDownloadPercent(s);
  pill.classList.remove('hidden');
  action.dataset.status = status;
  els.appUpdatePillProgress.style.strokeDashoffset = String(100 - percent);
  action.setAttribute('aria-label', appUpdatePillLabel(status, percent));
  // aria-disabled rather than disabled: a disabled button stops receiving the
  // pointer events that open the card, which is where the progress is shown.
  if (s.installBusy) action.setAttribute('aria-disabled', 'true');
  else action.removeAttribute('aria-disabled');
  setAppUpdatePillDisclosure(true);
  syncLiveTokenRateFooterState();
}
function releaseNoteHistoryForCurrentLocale(latest) {
  return appUpdatePresentationApi.releaseNoteHistoryForLocale(latest, currentLocale());
}
function buildAppUpdateNoteItemNode(item) {
  const row = document.createElement('li');
  const { lead, body } = appUpdatePresentationApi.splitReleaseNoteLead(item);
  if (!lead) {
    row.textContent = body;
    return row;
  }
  const strong = document.createElement('strong');
  strong.textContent = lead;
  row.append(strong, document.createTextNode(/[:]$/.test(lead) ? ` ${body}` : body));
  return row;
}
function buildAppUpdateNoteGroupNodes(groups) {
  return groups.map((group) => {
    const section = document.createElement('section');
    section.className = 'app-update-note-group';
    const title = document.createElement('div');
    title.className = 'app-update-note-title';
    title.textContent = String(group?.title || '');
    const list = document.createElement('ul');
    for (const item of Array.isArray(group?.items) ? group.items : []) {
      list.append(buildAppUpdateNoteItemNode(String(item || '')));
    }
    section.append(title, list);
    return section;
  });
}
function buildAppUpdateReleaseLink(className, label, url) {
  const link = document.createElement('button');
  link.type = 'button';
  link.className = `${className} app-update-release-link`;
  link.dataset.releaseUrl = url;
  link.textContent = label;
  return link;
}
// One section per release, newest first. A single release is already named by the
// heading above it, so it goes without its own version line.
function buildAppUpdateReleaseNodes(entries) {
  const showVersions = entries.length > 1;
  return entries.map((entry) => {
    const section = document.createElement('section');
    section.className = 'app-update-release';
    if (showVersions) {
      const label = `v${entry.version}`;
      const head = entry.htmlUrl
        ? buildAppUpdateReleaseLink('app-update-release-version', label, entry.htmlUrl)
        : Object.assign(document.createElement('div'), { className: 'app-update-release-version', textContent: label });
      if (entry.htmlUrl) head.setAttribute('aria-description', t('settings.appUpdate.viewFullRelease'));
      // A wrapper, because a stuck scroll-state container styles its descendants,
      // not itself.
      const wrapper = document.createElement('div');
      wrapper.className = 'app-update-release-head';
      wrapper.append(head);
      section.append(wrapper);
    }
    // Every item: these are written summaries, so cutting them short hides whole
    // groups (a release's fixes come last) rather than trimming noise.
    section.append(...buildAppUpdateNoteGroupNodes(entry.groups));
    return section;
  });
}
function buildAppUpdateReleaseHistoryNodes(s) {
  const history = releaseNoteHistoryForCurrentLocale(s?.latest);
  const entries = history
    .filter((entry, _index, all) => all.length > 1 || entry.groups.length > 0);
  const nodes = buildAppUpdateReleaseNodes(entries);
  // A single release has no version heading to open its page, so it gets an
  // explicit link after its notes — even when the locale carries no groups and
  // the link is the body's only node.
  if (history.length === 1 && history[0]?.htmlUrl) {
    nodes.push(buildAppUpdateReleaseLink('app-update-release-full', t('settings.appUpdate.viewFullRelease'), history[0].htmlUrl));
  }
  if (nodes.length > 0 && s?.latest?.releaseHistoryTruncated && s.releasesUrl) {
    nodes.push(buildAppUpdateReleaseLink('app-update-release-older', t('settings.appUpdate.olderReleases'), s.releasesUrl));
  }
  return { entries, nodes };
}
// Download progress pushes many times a second. Rebuilding the notes on each one
// would reset the reader's scroll position, so they are rebuilt only when what
// they say changes.
function appUpdateNotesContentKey(s) {
  return JSON.stringify([currentLocale(), s?.currentVersion || '', s?.latest?.version || '', s?.latest?.releaseNoteHistory || null, s?.latest?.releaseNotes || null, Boolean(s?.latest?.releaseHistoryTruncated)]);
}
// The card explains; the button under it acts. A second action button in the
// card only repeated the one the pointer had just passed over.
function renderAppUpdatePopover(s) {
  const mode = appUpdatePresentationApi.appUpdateActionMode(s);
  const version = s?.latest?.version || s?.installVersion || '';
  if (!s || !mode || !version) {
    hideAppUpdatePopover();
    return false;
  }
  const status = appUpdatePillStatus(s, mode);
  const percent = appUpdateDownloadPercent(s);
  const heading = {
    available: [t('settings.appUpdate.availableTitle', { version }), t('settings.appUpdate.currentVersion', { version: s.currentVersion })],
    release: [t('settings.appUpdate.availableTitle', { version }), t('settings.appUpdate.currentVersion', { version: s.currentVersion })],
    downloading: [t('settings.appUpdate.downloading', { percent }), `v${version}`],
    downloaded: [t('settings.appUpdate.readyTitle', { version }), t('settings.appUpdate.ready')],
    installing: [t('settings.appUpdate.installStarting'), `v${version}`]
  }[status];
  els.appUpdatePopoverTitle.textContent = heading[0];
  els.appUpdatePopoverSubtitle.textContent = heading[1];
  const contentKey = appUpdateNotesContentKey(s);
  if (els.appUpdatePopoverBody.dataset.contentKey !== contentKey) {
    const { nodes } = buildAppUpdateReleaseHistoryNodes(s);
    els.appUpdatePopoverBody.replaceChildren(...nodes);
    els.appUpdatePopoverBody.dataset.contentKey = contentKey;
    els.appUpdatePopoverBody.classList.toggle('hidden', nodes.length === 0);
  }
  els.appUpdatePopoverDismiss.classList.toggle('hidden', mode === 'install' || Boolean(s.installBusy));
  return true;
}
function positionAppUpdatePopover() {
  const rect = els.appUpdatePill.getBoundingClientRect();
  const width = Math.min(320, window.innerWidth - 24);
  const left = Math.max(12, Math.min(window.innerWidth - width - 12, rect.right - width));
  const bottom = Math.max(12, window.innerHeight - rect.top + 8);
  els.appUpdatePopover.style.width = `${width}px`;
  els.appUpdatePopover.style.left = `${left}px`;
  els.appUpdatePopover.style.bottom = `${bottom}px`;
  els.appUpdatePopover.style.maxHeight = `${appUpdatePresentationApi.appUpdatePopoverMaxHeight({ viewportHeight: window.innerHeight, bottom })}px`;
}
function clearAppUpdateCardTimers() {
  clearTimeout(appUpdateCardOpenTimer);
  clearTimeout(appUpdateCardCloseTimer);
  appUpdateCardOpenTimer = 0;
  appUpdateCardCloseTimer = 0;
}
function showAppUpdatePopover() {
  clearAppUpdateCardTimers();
  if (els.appUpdatePill.classList.contains('hidden') || typeof els.appUpdatePopover.showPopover !== 'function') return false;
  if (!renderAppUpdatePopover(state.appUpdate)) return false;
  positionAppUpdatePopover();
  if (!els.appUpdatePopover.matches(':popover-open')) els.appUpdatePopover.showPopover();
  return true;
}
function hideAppUpdatePopover() {
  clearAppUpdateCardTimers();
  if (!els.appUpdatePopover?.matches(':popover-open')) return;
  // Only focus that was inside the card goes back to the button. A card that
  // closes because the pointer left it must not pull focus to the button.
  const focusWasInside = els.appUpdatePopover.contains(document.activeElement);
  els.appUpdatePopover.hidePopover();
  if (focusWasInside && !els.appUpdatePill.classList.contains('hidden')) {
    suppressAppUpdateCardFocusOpen = true;
    els.appUpdatePillAction.focus();
  }
}
function scheduleAppUpdatePopoverOpen() {
  clearAppUpdateCardTimers();
  if (els.appUpdatePopover.matches(':popover-open')) return;
  appUpdateCardOpenTimer = setTimeout(showAppUpdatePopover, APP_UPDATE_CARD_OPEN_DELAY_MS);
}
function scheduleAppUpdatePopoverClose() {
  clearAppUpdateCardTimers();
  appUpdateCardCloseTimer = setTimeout(() => {
    appUpdateCardCloseTimer = 0;
    // Keyboard focus inside the card holds it open until focus leaves.
    if (els.appUpdatePopover.contains(document.activeElement)) return;
    hideAppUpdatePopover();
  }, APP_UPDATE_CARD_CLOSE_DELAY_MS);
}
function renderAppUpdateNotes(s) {
  const version = s?.latest?.version || '';
  const contentKey = appUpdateNotesContentKey(s);
  if (els.appUpdateNotesBody.dataset.contentKey !== contentKey) {
    const { entries, nodes } = version ? buildAppUpdateReleaseHistoryNodes(s) : { entries: [], nodes: [] };
    const visible = Boolean(version && nodes.length > 0);
    els.appUpdateNotes.classList.toggle('hidden', !visible);
    if (!visible) {
      setSettingsAccordionExpanded(els.appUpdateNotes, els.appUpdateNotesToggle, els.appUpdateNotesDetails, false);
      els.appUpdateNotesTitle.textContent = '';
      els.appUpdateNotesBody.replaceChildren();
      delete els.appUpdateNotesBody.dataset.contentKey;
      return;
    }

    els.appUpdateNotesTitle.textContent = entries.length > 1
      ? t('settings.appUpdate.changesSince', { version: s.currentVersion })
      : t('settings.appUpdate.whatsNew', { version });
    els.appUpdateNotesBody.replaceChildren(...nodes);
    els.appUpdateNotesBody.dataset.contentKey = contentKey;
  }
  if (s.hasUpdate && state.appUpdateNotesPresentedVersion !== version) {
    // The disclosure may have just changed from display:none. Commit its
    // collapsed grid once so the first automatic reveal can transition too.
    els.appUpdateNotesDetails.getBoundingClientRect();
    setSettingsAccordionExpanded(els.appUpdateNotes, els.appUpdateNotesToggle, els.appUpdateNotesDetails, true);
    state.appUpdateNotesPresentedVersion = version;
  }
}
function renderSettingsAppUpdateRow() {
  const s = state.appUpdate;
  if (!s) {
    els.appUpdateInstalled.textContent = '—';
    els.appUpdateLatest.textContent = t('settings.common.notChecked');
    els.appUpdateLatest.classList.remove('is-available');
    els.appUpdateCheckedAt.textContent = '';
    els.appUpdateCheckButton.disabled = false;
    els.appUpdateCheckButton.textContent = t('settings.appUpdate.check');
    els.appUpdateViewReleaseButton.classList.add('hidden');
    els.appUpdateMessage.textContent = '';
    els.appUpdateMessage.classList.remove('error');
    renderAppUpdateNotes(null);
    return;
  }
  els.appUpdateInstalled.textContent = `v${s.currentVersion}`;
  const presentation = appUpdatePresentationApi.appUpdateStatusPresentation(s);
  const displayVersion = presentation.displayVersion;
  const available = Boolean(displayVersion && (s.hasUpdate || s.downloaded));
  els.appUpdateLatest.classList.toggle('is-available', available);
  els.appUpdateCheckedAt.textContent = s.lastCheckedAt && !s.lastError
    ? t('settings.appUpdate.lastChecked', { age: compactAge(s.lastCheckedAt) })
    : '';
  if (displayVersion) {
    const status = presentation.latestStatusKey ? t(presentation.latestStatusKey) : '';
    // Beside the installed version, "up to date" needs no second version number.
    els.appUpdateLatest.textContent = presentation.latestStatusKey === 'settings.appUpdate.upToDateShort'
      ? status
      : status
        ? t('settings.appUpdate.latestWithStatus', { version: displayVersion, status })
        : available
          ? t('settings.appUpdate.availableShort', { version: displayVersion })
          : `${t('settings.appUpdate.latest')} v${displayVersion}`;
    const actionMode = appUpdatePresentationApi.appUpdateActionMode(s);
    els.appUpdateViewReleaseButton.classList.toggle('app-update-primary', actionMode === 'download' || actionMode === 'install');
    els.appUpdateViewReleaseButton.classList.toggle('hidden', !actionMode);
    els.appUpdateViewReleaseButton.disabled = Boolean(s.installBusy);
    els.appUpdateViewReleaseButton.textContent = actionMode === 'install'
      ? t('settings.appUpdate.restart')
      : actionMode === 'download'
        ? t('settings.appUpdate.download')
        : t('settings.appUpdate.viewRelease');
  } else {
    els.appUpdateLatest.textContent = s.lastError
      ? t('settings.appUpdate.unavailable')
      : s.lastCheckedAt
        ? t('settings.appUpdate.upToDate')
        : t('settings.common.notChecked');
    els.appUpdateViewReleaseButton.classList.add('hidden');
  }
  // installRetryBlocked as well as busy: the main process stops running checks once
  // an attempt is spent, so without this the button would sit live and do nothing.
  // It is not folded into installBusy, which would disable View release along with
  // it and take away the one path a spent attempt leaves working.
  els.appUpdateCheckButton.disabled = Boolean(s.checking || s.installBusy || s.installRetryBlocked);
  els.appUpdateCheckButton.textContent = s.checking ? t('settings.appUpdate.checking') : t('settings.appUpdate.check');
  renderAppUpdateNotes(s);
  if (s.installPhase === 'downloading') {
    const percent = Number.isFinite(s.installProgress) ? Math.round(s.installProgress) : 0;
    els.appUpdateMessage.textContent = t('settings.appUpdate.downloading', { percent });
    els.appUpdateMessage.classList.remove('error');
  } else if (s.installStarting) {
    els.appUpdateMessage.textContent = t('settings.appUpdate.installStarting');
    els.appUpdateMessage.classList.remove('error');
  } else if (s.downloaded) {
    els.appUpdateMessage.textContent = t('settings.appUpdate.ready');
    els.appUpdateMessage.classList.remove('error');
  } else if (s.installError) {
    els.appUpdateMessage.textContent = t(appUpdatePresentationApi.appUpdateInstallErrorMessageKey(s.installErrorKind));
    els.appUpdateMessage.classList.add('error');
  } else if (s.lastError) {
    const error = t(presentation.errorKey);
    const age = compactAge(presentation.lastSuccessfulCheckAt);
    els.appUpdateMessage.textContent = age
      ? t('settings.appUpdate.errorWithLastSuccess', { error, age })
      : error;
    els.appUpdateMessage.classList.add('error');
  } else {
    els.appUpdateMessage.textContent = '';
    els.appUpdateMessage.classList.remove('error');
  }
}

// Per-field edit state. `dirty` keeps a settings push from overwriting text
// that has not been stored (an edit in progress or a refused value), and the
// revision lets a save that finishes after a newer edit leave that edit alone.
const networkProxyDrafts = {
  proxyUrl: { revision: 0, dirty: false },
  noProxy: { revision: 0, dirty: false }
};
// The last refused save, kept until that field is edited again so the next
// settings push does not wipe the reason off screen.
let networkProxyError = null;
const PROXY_SETTING_ERROR_CODES = ['proxy_invalid_url', 'proxy_unsupported_scheme', 'proxy_credentials_unsupported', 'proxy_bypass_unsupported', 'proxy_bypass_too_long'];

function networkProxyInput(field) {
  return field === 'proxyUrl' ? els.proxyUrlInput : els.noProxyInput;
}

function syncNetworkProxyControls() {
  if (!els.proxyUrlInput) return;
  for (const field of Object.keys(networkProxyDrafts)) {
    const input = networkProxyInput(field);
    if (input && document.activeElement !== input && !networkProxyDrafts[field].dirty) {
      input.value = state.settings?.[field] || '';
    }
  }
  if (els.networkProxySource) {
    const source = state.settings?.networkProxySource || 'system';
    els.networkProxySource.textContent = t(`settings.proxy.source.${source}`);
  }
  if (els.proxyUrlError) {
    els.proxyUrlError.hidden = !networkProxyError;
    els.proxyUrlError.textContent = networkProxyError ? t(`settings.proxy.error.${networkProxyError.code}`) : '';
  }
}

function markNetworkProxyDraft(field) {
  networkProxyDrafts[field].revision += 1;
  networkProxyDrafts[field].dirty = true;
  if (networkProxyError?.field !== field) return;
  networkProxyError = null;
  syncNetworkProxyControls();
}

async function saveNetworkProxySetting(field) {
  const draft = networkProxyDrafts[field];
  const revision = draft.revision;
  let code = '';
  try {
    await saveSettings({ [field]: networkProxyInput(field).value });
  } catch (error) {
    const message = String(error?.message || '');
    code = PROXY_SETTING_ERROR_CODES.find((candidate) => message.includes(candidate)) || 'save_failed';
  }
  // A newer edit owns the field now; this outcome no longer describes it.
  if (draft.revision !== revision) return;
  // A refused value stays dirty, so it is left in place to be corrected.
  draft.dirty = Boolean(code);
  networkProxyError = code ? { field, code } : (networkProxyError?.field === field ? null : networkProxyError);
  preserveSettingsPanelScroll(syncNetworkProxyControls);
}

function renderAutomaticAppUpdateControl() {
  if (!els.automaticAppUpdatesInput) return;
  const control = appUpdatePresentationApi.automaticAppUpdateControlState({
    preferenceEnabled: state.settings?.automaticAppUpdates,
    updateState: state.appUpdate
  });
  els.automaticAppUpdatesInput.checked = control.checked;
  els.automaticAppUpdatesInput.disabled = control.disabled;
  els.automaticAppUpdatesRow?.classList.toggle('is-disabled', control.unavailable);
  if (els.automaticAppUpdatesNote) {
    els.automaticAppUpdatesNote.textContent = t(control.descriptionKey);
  }
}

// The About card's GitHub button shows the repository's star count beside its
// label. Main caches the number, so this asks each time General opens and keeps
// the button label-only until a count arrives. The first time the button is
// actually on screen after launch, it breathes and the count rolls up, once.
let aboutStarsRequest = null;
let aboutStarsIntroPlayed = false;
let aboutStarsIntroObserver = null;
function formatAboutStars(stars) {
  const locale = currentLocale();
  return stars < 10_000
    ? new Intl.NumberFormat(locale).format(stars)
    : new Intl.NumberFormat(locale, { notation: 'compact', maximumFractionDigits: 1 }).format(stars);
}
function renderAboutStarOdometer(text) {
  const reel = document.createElement('span');
  reel.className = 'about-star-odometer';
  reel.setAttribute('aria-hidden', 'true');
  const columns = [];
  for (const char of text) {
    if (!/\d/.test(char)) {
      reel.append(char);
      continue;
    }
    const column = document.createElement('span');
    column.className = 'about-star-odometer-digit';
    for (let digit = 0; digit <= 9; digit += 1) {
      const cell = document.createElement('span');
      cell.textContent = String(digit);
      column.append(cell);
    }
    reel.append(column);
    columns.push([column, Number(char)]);
  }
  const label = document.createElement('span');
  label.className = 'about-star-odometer-text';
  label.textContent = text;
  els.aboutStarCountValue.replaceChildren(reel, label);
  // The columns rest at fractional offsets (n × 1.2em), and text under such a
  // transform rounds to a different device pixel per digit, so once the last
  // column stops the reel is swapped for the plain number.
  const last = columns.at(-1)?.[0];
  const settle = (event) => {
    if (event.target !== last || event.propertyName !== 'transform') return;
    last.removeEventListener('transitionend', settle);
    last.removeEventListener('transitioncancel', settle);
    if (els.aboutStarCountValue.contains(reel)) els.aboutStarCountValue.textContent = text;
  };
  last?.addEventListener('transitionend', settle);
  last?.addEventListener('transitioncancel', settle);
  // Two frames, so every column is laid out at 0 before it slides.
  requestAnimationFrame(() => requestAnimationFrame(() => {
    columns.forEach(([column, digit], index) => {
      column.style.transitionDelay = `${index * 90}ms`;
      column.style.transform = `translateY(calc(${-digit} * 1.2em))`;
    });
  }));
}
function renderAboutStars({ roll = false } = {}) {
  const stars = state.repositoryStars;
  const known = Number.isSafeInteger(stars) && stars >= 0;
  els.aboutStarCount.hidden = !known;
  const text = known ? formatAboutStars(stars) : '';
  if (!roll && els.aboutStarCountValue.dataset.value === text) return;
  els.aboutStarCountValue.dataset.value = text;
  if (roll && known) renderAboutStarOdometer(text);
  else els.aboutStarCountValue.textContent = text;
}
function playAboutStarsIntro() {
  aboutStarsIntroPlayed = true;
  if (prefersReducedMotion()) return;
  const button = els.openRepositoryButton;
  const settle = (event) => {
    if (event.target !== button || event.animationName !== 'about-star-breathe') return;
    button.classList.remove('is-arriving');
    button.removeEventListener('animationend', settle);
  };
  button.addEventListener('animationend', settle);
  button.classList.add('is-arriving');
  renderAboutStars({ roll: true });
}
// The About card sits below the fold when General opens, so the intro waits
// until the button scrolls into view rather than playing unseen.
function scheduleAboutStarsIntro() {
  if (aboutStarsIntroPlayed || aboutStarsIntroObserver || typeof IntersectionObserver !== 'function') return;
  aboutStarsIntroObserver = new IntersectionObserver((entries) => {
    // isIntersecting is also true for a partly clipped button on the first report.
    if (!entries.some((entry) => entry.isIntersecting && entry.intersectionRatio >= 1)) return;
    aboutStarsIntroObserver.disconnect();
    aboutStarsIntroObserver = null;
    playAboutStarsIntro();
  }, { threshold: 1 });
  aboutStarsIntroObserver.observe(els.openRepositoryButton);
}
function refreshAboutStars() {
  aboutStarsRequest ||= Promise.resolve(window.tokenMonitor.getRepositoryStars?.())
    .then((stars) => {
      if (Number.isSafeInteger(stars)) state.repositoryStars = stars;
    }, () => {})
    .finally(() => {
      aboutStarsRequest = null;
      renderAboutStars();
      // Only a real count is worth an intro; a failed lookup leaves it for a retry.
      if (Number.isSafeInteger(state.repositoryStars)) scheduleAboutStarsIntro();
    });
  return aboutStarsRequest;
}
// Feedback for the click that opens the repository: the star pops and, with
// motion allowed, throws a ring of sparks.
function celebrateAboutStar() {
  const button = els.openRepositoryButton;
  button.classList.remove('is-popping');
  void button.offsetWidth;
  button.classList.add('is-popping');
  setTimeout(() => button.classList.remove('is-popping'), 600);
  if (prefersReducedMotion() || els.aboutStarCount.hidden) return;
  const icon = els.aboutStarCount.querySelector('.about-settings-star-icon').getBoundingClientRect();
  const box = button.getBoundingClientRect();
  for (let index = 0; index < 8; index += 1) {
    const spark = document.createElement('span');
    const angle = (Math.PI * 2 * index) / 8;
    const distance = 14 + (index % 3) * 3;
    spark.className = 'about-settings-star-spark';
    spark.style.left = `${icon.left - box.left + icon.width / 2 - 2}px`;
    spark.style.top = `${icon.top - box.top + icon.height / 2 - 2}px`;
    spark.style.setProperty('--spark-x', `${Math.cos(angle) * distance}px`);
    spark.style.setProperty('--spark-y', `${Math.sin(angle) * distance}px`);
    spark.addEventListener('animationend', () => spark.remove(), { once: true });
    button.append(spark);
  }
}
function compactAge(value) {
  const date = value ? new Date(value) : null;
  if (!date || Number.isNaN(date.getTime())) return '';
  const diffMs = Math.max(0, Date.now() - date.getTime());
  if (diffMs < 45_000) return t('settings.age.justNow');
  const minutes = Math.round(diffMs / 60000);
  if (minutes < 60) return t('settings.age.minutesAgo', { minutes });
  const hours = Math.round(minutes / 60);
  if (hours < 24) return t('settings.age.hoursAgo', { hours });
  return t('settings.age.daysAgo', { days: Math.round(hours / 24) });
}
function colorWithAlpha(hex, alpha) {
  const raw = String(hex || '').replace('#', '');
  if (!/^[0-9a-f]{6}$/i.test(raw)) return `rgba(183, 234, 212, ${alpha})`;
  const r = parseInt(raw.slice(0, 2), 16);
  const g = parseInt(raw.slice(2, 4), 16);
  const b = parseInt(raw.slice(4, 6), 16);
  return `rgba(${r}, ${g}, ${b}, ${alpha})`;
}

function renderTokscaleStatus() {
  if (!els.tokscaleGroup) return;
  const status = state.tokscaleStatus;
  if (status?.supported === false) {
    els.tokscaleGroup.classList.add('hidden');
    return;
  }
  els.tokscaleGroup.classList.remove('hidden');
  const current = status?.current;
  els.tokscaleInstalled.textContent = current?.version
    ? versionText(current.version)
    : t(status ? 'settings.tokscale.versionUnknown' : 'settings.common.checking');
  const build = status?.bundledBuild;
  els.tokscaleBundledBuildRow.classList.toggle('hidden', !build);
  els.tokscaleBundledBuild.textContent = build ? `fork ${build.commit.slice(0, 8)}` : '';
}

async function refreshTokscaleStatus() {
  if (!window.tokenMonitor.getTokscaleStatus) return;
  try {
    state.tokscaleStatus = await window.tokenMonitor.getTokscaleStatus();
  } catch (_) {
    state.tokscaleStatus = {};
  }
  renderTokscaleStatus();
}
function easeOutQuart(t) { return 1 - Math.pow(1 - t, 4); }

// A single in-flight tween on the headline number. Without cancelling it, an
// orphaned loop from the previous period keeps writing its old value every
// frame and overwrites a later static update (e.g. switching to a zero period
// mid-animation).
let numberAnimHandle = 0;
let numberAnimTarget = null;
let numberAnimValue = 0;
let settleNumberRoll = null;
function cancelNumberAnimation() {
  settleNumberRoll?.();
  settleNumberRoll = null;
  if (numberAnimHandle) cancelAnimationFrame(numberAnimHandle);
  numberAnimHandle = 0;
  numberAnimTarget = null;
}

function headlineNumberIsAnimatingTo(value) {
  return Boolean(numberAnimHandle) && numberAnimTarget === value;
}

function animateNumber(el, from, to, duration = 1000, onDone = null, { synchronized = false } = {}) {
  const rolling = tokenNumberAnimationApi.normalize(state.settings?.tokenNumberAnimation) === 'roll';
  const rollSnapshot = rolling ? tokenNumberAnimationApi.capture(el) : null;
  cancelNumberAnimation();
  if (prefersReducedMotion()) {
    el.textContent = formatNumber(to);
    numberAnimValue = to;
    if (typeof onDone === 'function') onDone();
    return;
  }
  if (rolling) {
    duration = tokenNumberAnimationApi.duration;
    settleNumberRoll = tokenNumberAnimationApi.beginRoll(el, formatNumber(from), formatNumber(to), to > from, () => {
      el.textContent = formatNumber(to);
      updateTotalCompact(to);
    }, rollSnapshot, { period: synchronized });
  }
  const start = performance.now();
  const delta = to - from;
  numberAnimTarget = to;
  numberAnimValue = rolling ? to : from;
  function frame(now) {
    const progress = Math.min(1, (now - start) / duration);
    if (!rolling) {
      numberAnimValue = from + delta * easeOutQuart(progress);
      el.textContent = formatNumber(numberAnimValue);
    }
    if (progress < 1) {
      numberAnimHandle = requestAnimationFrame(frame);
    } else {
      settleNumberRoll?.();
      settleNumberRoll = null;
      numberAnimHandle = 0;
      numberAnimTarget = null;
      numberAnimValue = to;
      if (typeof onDone === 'function') onDone();
    }
  }
  numberAnimHandle = requestAnimationFrame(frame);
}

function animateTotalNumber(el, from, to, duration, options) {
  animateNumber(el, from, to, duration, () => updateTotalCompact(to), options);
}

const rowBarAnimations = new Map();

function prefersReducedMotion() {
  return motionPreferenceApi.shouldReduceMotion(state.settings?.reduceMotion, reducedMotionMedia?.matches);
}

function settleMotionAnimations() {
  cancelTokenRateBoost(undefined, { suppressClick: false });
  // A visible headline at rest already reads its final value, which can be "—"
  // for a total not known yet; only one mid-animation needs settling onto its
  // number. A built-in view repaints its headline before it is shown again.
  const headlineMoving = Boolean(numberAnimHandle || settleNumberRoll);
  cancelNumberAnimation();
  if (headlineMoving) {
    numberAnimValue = state.currentTotal;
    els.totalTokens.textContent = formatNumber(state.currentTotal);
    updateTotalCompact(state.currentTotal);
  }
  homeLimitMotion.settle();
  for (const animation of document.getAnimations?.() || []) {
    try { animation.finish(); } catch (_) { animation.cancel(); }
  }
  rowBarAnimations.clear();
}

function applyReduceMotionPreference(value) {
  const preference = motionPreferenceApi.normalize(value);
  document.documentElement.dataset.reduceMotion = preference;
  pluginViewHost?.refreshMotion();
  if (motionPreferenceApi.shouldReduceMotion(preference, reducedMotionMedia?.matches)) settleMotionAnimations();
  return preference;
}

function animateBarBetween(
  fill,
  fromScale,
  toScale,
  delay = 0,
  duration = 420,
  easing = 'cubic-bezier(0.22, 1, 0.36, 1)',
  startedAt = null
) {
  if (!fill?.animate) return;
  const previous = rowBarAnimations.get(fill);
  const previousIsActive = previous?.animation.pending || previous?.animation.playState === 'running';
  if (previousIsActive && Math.abs(previous.target - toScale) < 0.001) return;
  for (const animation of fill.getAnimations()) animation.cancel();
  rowBarAnimations.delete(fill);
  if (Math.abs(toScale - fromScale) < 0.001) return;
  const animation = fill.animate([
    { transform: `scaleX(${fromScale})` },
    { transform: `scaleX(${toScale})` }
  ], {
    duration,
    delay,
    easing,
    fill: 'backwards'
  });
  if (startedAt !== null) animation.startTime = startedAt;
  const motion = { animation, target: toScale };
  const forget = () => {
    if (rowBarAnimations.get(fill) === motion) rowBarAnimations.delete(fill);
  };
  animation.onfinish = forget;
  animation.oncancel = forget;
  rowBarAnimations.set(fill, motion);
}

function applyBarScale(fill, scale) {
  const safeScale = Math.max(0, Math.min(1, Number(scale) || 0));
  fill.style.setProperty('--bar-scale', String(safeScale));
  if (!state.animateBarsFromZero || prefersReducedMotion() || !fill.animate) return;
  animateBarBetween(fill, 0, safeScale, 0, 420);
}

const DEVICE_DELETE_CONFIRMATION_MS = 3000;
const armedDeviceDeleteButtons = new Set();
const devicesBeingDeleted = new Set();
const deviceDeleteConfirmationTimers = new WeakMap();

function clearDeviceDeleteConfirmationTimer(remove) {
  const timer = deviceDeleteConfirmationTimers.get(remove);
  if (timer === undefined) return;
  clearTimeout(timer);
  deviceDeleteConfirmationTimers.delete(remove);
}

function resetDeviceDeleteConfirmation(remove, defaultText = remove.dataset.idleText || '') {
  clearDeviceDeleteConfirmationTimer(remove);
  armedDeviceDeleteButtons.delete(remove);
  remove.dataset.confirm = '';
  remove.querySelector('.device-delete-label').textContent = defaultText;
}

function armDeviceDeleteConfirmation(remove) {
  clearDeviceDeleteConfirmationTimer(remove);
  armedDeviceDeleteButtons.add(remove);
  remove.dataset.confirm = 'true';
  remove.querySelector('.device-delete-label').textContent = remove.dataset.confirmText;
  const timer = setTimeout(() => resetDeviceDeleteConfirmation(remove), DEVICE_DELETE_CONFIRMATION_MS);
  deviceDeleteConfirmationTimers.set(remove, timer);
}

document.addEventListener('pointerdown', (event) => {
  for (const remove of armedDeviceDeleteButtons) {
    if (remove !== event.target && !remove.contains?.(event.target)) {
      resetDeviceDeleteConfirmation(remove);
    }
  }
});

const overflowText = window.TokenMonitorOverflowText.create({
  document, window, prefersReducedMotion,
  enabled: element => !element.classList.contains('has-subagent-count')
    && Boolean(element.closest('.session-mode, .home-session-row') || element.id === 'syncConnectionEndpoint')
});

function bindHoverMarquee(element) { overflowText.bind(element); }
function setHoverMarqueeText(element, value) { overflowText.setText(element, value); }

bindHoverMarquee(els.syncConnectionEndpoint);

// Two clicks to remove from sync settings: the first arms the button, the
// second deletes. The usage view has no device-management actions.
function createDeviceRemoveButton(deviceId, deleteText, deleteConfirmText) {
  const remove = document.createElement('button');
  remove.type = 'button';
  remove.className = 'device-delete-button';
  remove.dataset.deviceId = deviceId;
  remove.dataset.idleText = deleteText;
  remove.dataset.confirmText = deleteConfirmText;
  remove.disabled = devicesBeingDeleted.has(deviceId);
  const label = document.createElement('span');
  label.className = 'device-delete-label';
  label.textContent = deleteText;
  remove.append(label);
  const resetConfirmation = () => resetDeviceDeleteConfirmation(remove);
  remove.addEventListener('blur', resetConfirmation);
  remove.addEventListener('click', async () => {
    if (devicesBeingDeleted.has(deviceId)) return;
    if (remove.dataset.confirm !== 'true') {
      armDeviceDeleteConfirmation(remove);
      return;
    }
    remove.disabled = true;
    devicesBeingDeleted.add(deviceId);
    try {
      await window.tokenMonitor.deleteDevice(deviceId);
      resetConfirmation();
      await refreshStats();
    } catch (_) {
      resetConfirmation();
    } finally {
      devicesBeingDeleted.delete(deviceId);
      // Stats may have replaced the original button while IPC was pending.
      for (const current of [remove, ...document.querySelectorAll('.device-delete-button')]) {
        if (current.dataset.deviceId !== deviceId) continue;
        current.disabled = false;
        resetDeviceDeleteConfirmation(current);
      }
    }
  });
  return remove;
}

function applyHomeListMark(mark, iconKind, color) {
  if (iconKind.kind === 'icon') {
    mark.className = `home-list-mark row-icon ${iconKind.iconClass}`;
    mark.style.background = '';
    return;
  }
  mark.className = 'home-list-mark';
  mark.style.background = color;
}

function deviceRuntimeLabel(value) {
  if (value === 'electron-widget') return t('devices.runtime.widget');
  if (value === 'headless-agent') return t('devices.runtime.agent');
  return String(value || '');
}

function relativeAgeLabel(value) {
  const date = value ? new Date(value) : null;
  if (!date || Number.isNaN(date.getTime())) return '';
  const diffMs = Math.max(0, Date.now() - date.getTime());
  if (diffMs < 45_000) return t('settings.age.justNow');
  const minutes = Math.round(diffMs / 60000);
  if (minutes < 60) return t('settings.age.minutesAgo', { minutes });
  const hours = Math.round(minutes / 60);
  return hours < 24
    ? t('settings.age.hoursAgo', { hours })
    : t('settings.age.daysAgo', { days: Math.round(hours / 24) });
}

function deviceSyncedLabel(value) {
  const age = relativeAgeLabel(value);
  return age ? t('devices.synced', { age }) : '';
}

function limitViewAvailable() {
  return enabledLimitProviderSet().size > 0;
}

function syncProvenanceActive() {
  return state.mode === 'sync' || Boolean(String(state.settings?.hubUrl || '').trim());
}

function limitProviderProvenance(provider) {
  return limitProviderPresentationApi.limitProviderProvenance(provider, {
    localDeviceId: state.settings?.deviceId || '',
    syncActive: syncProvenanceActive(),
    devices: state.stats?.devices || []
  });
}

function pluginLimitMetadata(id) {
  const active = state.pluginCatalog?.limits?.modules?.find(module => module.id === id);
  if (active) return { ...active, status: 'active' };
  for (const plugin of state.pluginCatalog?.plugins || []) {
    const module = plugin.limits?.find(module => `plugin:${plugin.id}:${module.id}` === id);
    if (module) return { ...module, id, label: module.name, status: plugin.status, identityIcon: plugin.identityIcon, presentation: { ...plugin.presentation, ...module.presentation } };
  }
  return null;
}

function desktopLimitProviders() {
  return [...LIMIT_PROVIDERS, ...(state.pluginCatalog?.limits?.modules || [])];
}
const accountSlotPanels = new Map();
const automaticAccountPanels = new Map();
const accountSlotLists = {};
let accountSlotListPending = false;
function limitAccountContext(providerId) {
  return { settings: state.settings, records: state.stats?.limits?.providers || [],
    devices: state.stats?.devices || [], localDeviceId: state.settings?.deviceId, probes: limitProbes,
    providerEnabled: limitProviderEnabled(providerId), presentation: state.settings?.limitAccountPresentation?.[providerId] };
}
function renderAccountSlotPanels() {
  for (const [id, panel] of accountSlotPanels) {
    panel.update(accountSlotLists[id] || [], localProviderStatuses(id),
      limitAccountContext(id));
  }
}

function refreshAccountSlotPanels() {
  if (accountSlotListPending) return;
  accountSlotListPending = true;
  const previousSlotLists = JSON.stringify(accountSlotLists);
  return Promise.all((state.settings?.limitAccountForms || []).filter(form => form.accountSlots && !form.accountSlotOwner).map(async ({ id }) => {
    const result = await window.tokenMonitor.limits.accountSlots.list(id);
    if (result.ok) accountSlotLists[id] = result.accounts;
  })).then(() => {
    if (previousSlotLists === JSON.stringify(accountSlotLists)) return;
    render();
    preserveSettingsPanelScroll(() => {
      renderAccountSlotPanels();
      for (const id of accountSlotPanels.keys()) renderExternalProviderStatus(id);
    });
  }).catch(() => {}).finally(() => { accountSlotListPending = false; });
}
function desktopLimitRecords() {
  const modules = new Map((state.pluginCatalog?.limits?.modules || []).map(module => [module.id, module]));
  return window.TokenMonitorAccountSlotsPanel.applyAccountOrder([...(state.stats?.limits?.providers || []), ...(state.pluginCatalog?.limits?.providers || []).filter(row => modules.has(row.provider)).map(row => ({ ...row, pluginQuota: modules.get(row.provider) }))], accountSlotLists, state.settings?.deviceId, state.settings?.limitAccountPresentation, state.settings?.maskLimitAccountEmails === true);
}
function desktopSurfaceStats() {
  return state.stats ? { ...state.stats, limits: { ...state.stats.limits, providers: desktopLimitRecords() }, pluginLimitModules: state.pluginCatalog?.limits?.modules || [] } : state.stats;
}
function refreshPluginLimitCredentialStatuses() {
  if (isSettingsSurfaceVisible()) pluginLimitSettings?.refreshCredentials();
}
function configuredLimitProviderOrder() {
  const enabled = enabledLimitProviderSet();
  return limitProviderOrderApi
    .normalizeLimitProviderOrder(state.settings?.limitProviderOrder, desktopLimitProviders())
    .filter((id) => enabled.has(id));
}

function configuredLimitProviderSelection() {
  const raw = state.pendingLimitProviderSelection?.limitProviders ?? state.settings?.limitProviders;
  const source = raw === undefined || raw === null ? DEFAULT_LIMIT_PROVIDER_ORDER : raw;
  return limitProviderOrderApi.normalizeLimitProviderSelection(source, desktopLimitProviders());
}

function enabledLimitProviderSet() {
  const limitsEnabled = state.pendingLimitProviderSelection?.limitsEnabled ?? state.settings?.limitsEnabled;
  if (limitsEnabled === false) return new Set();
  return new Set(configuredLimitProviderSelection());
}

function limitProviderEnabled(providerName) {
  return enabledLimitProviderSet().has(providerName);
}

function missingLimitProviderStatus() {
  return state.mode === 'sync' || String(state.settings?.hubUrl || '').trim() ? 'noSyncedData' : 'notConfigured';
}

const {
  creditsAmount,
  creditsCurrency,
  creditsMeterPercent,
  formatCompactMoney,
  formatMoney,
  isCreditsWindow,
  spendWindow
} = window.TokenMonitorLimitBalanceDisplay;

const { limitWindowLabel, mimoAccountGroups, mimoProductLabel } = window.TokenMonitorLimitWindowLabels;
const { limitWindowText } = window.TokenMonitorLimitWindowText;
let limitProbes = [];
let settingsLocalLimits = null;

const limitWindowsView = window.TokenMonitorLimitWindowsView.createLimitWindowsView({
  document,
  t,
  settings: () => state.settings,
  currentLocale,
  presentation: limitProviderPresentationApi,
  // The row's "· imac-m1" needs this device's id, whether sync is on and the
  // device list to name a reading's source against — the page's own context,
  // which the shared view cannot read for itself.
  provenanceContext: () => ({
    localDeviceId: state.settings?.deviceId || '',
    syncActive: syncProvenanceActive(),
    devices: state.stats?.devices || []
  }),
  motion: limitResetMotionApi,
  tooltip: {
    hasOpened: () => state.limitDetailTooltipHasOpened,
    markOpened() {
      state.limitDetailTooltipHasOpened = true;
    },
    release() {}
  },
  formatCompact,
  compactTokenThreshold: () => compactTokenApi.compactTokenUnitThreshold(
    effectiveCompactTokenUnits(), currentLocale()
  ),
  formatMoney,
  formatCompactMoney: (value, currency) => formatCompactMoney(
    value, currency, state.settings?.compactTokenUnits, currentLocale()
  ),
  formatPercent,
  formatDuration,
  formatLimitBoundary,
  limitFillPercent,
  limitModeSuffix,
  optionalFiniteNumber,
  colorWithAlpha,
  applyBarScale,
  creditsAmount,
  creditsCurrency,
  creditsMeterPercent,
  isCreditsWindow,
  spendWindow,
  limitWindowLabel,
  limitWindowText,
  mimoAccountGroups,
  mimoProductLabel,
  accountIdentity: accountIdentityApi,
  accountControl: codexAccountControl,
  codexAccounts: {
    matchesActive: (provider) => codexActiveAccountMatchesProvider(provider),
    switchTarget: (provider) => codexSwitchAccountForProvider(provider),
    canSwitchSystemAccount: () => Boolean(window.tokenMonitor?.codex?.switchSystemAccount)
  },
  hasMark: (id) => limitMarksWithIcon.has(id),
  pluginMark: id => {
    const module = state.pluginCatalog?.limits?.modules?.find(module => module.id === id);
    return module && (module.presentation?.icon || module.identityIcon) ? window.TokenMonitorPluginViews.navigationIcon(document, module, 12) : null;
  },
  formatAgo: (ms) => formatAgo(ms),
  openExternal: (url) => window.tokenMonitor.openExternal?.(url),
  knownAccounts: () => accountIdentityApi.dedupeAccounts([
    ...(localDeviceLimitsProviders() || []),
    ...(state.stats?.limits?.providers || [])
  ]),
  resetForecast: () => ({ busy: state.codexResetForecastBusy, forecast: state.codexResetForecast }),
  accountRefresh: {
    available: (provider) => LIMIT_PROVIDER_IDS.includes(provider?.provider)
      && typeof window.tokenMonitor?.limits?.refresh === 'function',
    probes: () => limitProbes,
    refresh: refreshLimitAccount
  }
});

function setLimitProbes(probes, local = settingsLocalLimits) {
  const previous = limitProbes;
  const previousLocal = settingsLocalLimits;
  limitProbes = Array.isArray(probes) ? probes : [];
  settingsLocalLimits = local;
  // Settings account rows without a reading say "Checking" while a probe for
  // them runs, so a probe starting or finishing repaints its provider's rows.
  if (isSettingsSurfaceVisible()) {
    const changed = new Set();
    const collectChanges = (before, after, sourceChanged = false) => {
      const previousByProvider = Map.groupBy(before, row => row?.provider);
      const nextByProvider = Map.groupBy(after, row => row?.provider);
      for (const id of new Set([...previousByProvider.keys(), ...nextByProvider.keys()])) {
        if (sourceChanged || JSON.stringify(previousByProvider.get(id)) !== JSON.stringify(nextByProvider.get(id))) {
          changed.add(id);
        }
      }
    };
    collectChanges(previous, limitProbes);
    if (previousLocal?.revision !== local?.revision) {
      collectChanges(previousLocal?.limits.providers || [], local?.limits.providers || [],
        previousLocal?.deviceId !== local?.deviceId);
    }
    if (changed.size) preserveSettingsPanelScroll(() => {
      for (const [id, panel] of accountSlotPanels) {
        if (!changed.has(id)) continue;
        panel.update(accountSlotLists[id] || [], localProviderStatuses(id), limitAccountContext(id));
        renderExternalProviderStatus(id);
      }
      for (const [id, panel] of automaticAccountPanels) {
        if (changed.has(id)) panel.controller.update(strictLocalProviderStatuses(id));
      }
      for (const [id, owner] of Object.entries(legacyAccountOwners || {})) if (changed.has(id)) owner.refreshReadings?.();
      if (changed.has('claude')) renderExternalProviderStatus('claude');
    });
  }
  limitWindowsView.syncLimitRefreshButtons();
}
let limitProbesPushed = false;
window.tokenMonitor?.limits?.onProbes?.(({ probes, local }) => {
  limitProbesPushed = true;
  setLimitProbes(probes, local);
});
// The probes already running when this page loaded; a push that arrived first is newer.
void window.tokenMonitor?.limits?.probes?.().then(({ probes, local }) => {
  if (!limitProbesPushed) setLimitProbes(probes, local);
}, () => {});

const {
  codexResetForecastExpired,
  limitAccountTitle,
  limitProviderPlan,
  limitRowShape,
  renderLimitProviderGroup,
  renderLimitProviderPending,
  renderLimitProviderSolo
} = limitWindowsView;

// The Limits page's ghost rows redraw each provider's last layout. A display
// cache on this device only: losing it costs a ghost that guesses one window.
const LIMIT_ROW_SHAPES_KEY = 'tokenMonitor.limitRowShapes';
let limitRowShapes = null;

function storedLimitRowShapes() {
  if (!limitRowShapes) {
    try {
      const parsed = JSON.parse(localStorage.getItem(LIMIT_ROW_SHAPES_KEY) || '{}');
      limitRowShapes = parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
    } catch (_) {
      limitRowShapes = {};
    }
  }
  return limitRowShapes;
}

// Only rows that drew windows are kept, so a failed reading does not shrink
// the ghost the provider gets on the next start.
function rememberLimitRowShapes(rows) {
  const shapes = storedLimitRowShapes();
  let changed = false;
  for (const row of rows) {
    if (row.classList.contains('limit-row-pending')) continue;
    const id = row.dataset.key;
    const shape = limitRowShape(row);
    if (!shape.some(Boolean) || JSON.stringify(shapes[id]) === JSON.stringify(shape)) continue;
    shapes[id] = shape;
    changed = true;
  }
  if (!changed) return;
  try {
    localStorage.setItem(LIMIT_ROW_SHAPES_KEY, JSON.stringify(shapes));
  } catch (_) {}
}

function optionalFiniteNumber(value) {
  if (value === null || value === undefined || value === '') return null;
  const number = Number(value);
  return Number.isFinite(number) ? number : null;
}

function formatHomeLimitWindowValue(window, showUsed) {
  if (window?.planStatus === 'expired') return t('limits.mimo.planExpired');
  if (String(window?.detail || '').toLowerCase() === 'unlimited') return t('settings.thirdparty.unlimited');
  if (isCreditsWindow(window)) {
    if (window.remaining == null) {
      return String(window.detail || '').toLowerCase() === 'unlimited'
        ? t('settings.thirdparty.unlimited')
        : (window.detail || '--');
    }
    return formatCompactMoney(window.remaining, window.currency, state.settings?.compactTokenUnits, currentLocale());
  }
  if (optionalFiniteNumber(window?.remainingPercent) == null && optionalFiniteNumber(window?.usedPercent) == null) return '—';
  const percent = limitFillPercent(window?.remainingPercent, window?.usedPercent, showUsed);
  // The module heading names the mode, so the reading stays a bare number.
  return formatPercent(percent);
}

function providersByLimitProviderId(providers) {
  const byId = new Map();
  for (const provider of providers || []) {
    const id = String(provider?.provider || '').trim().toLowerCase();
    if (!id) continue;
    if (!byId.has(id)) byId.set(id, []);
    byId.get(id).push(provider);
  }
  return byId;
}

function codexSwitchAccountForProvider(provider) {
  if (!provider || provider.provider !== 'codex') return null;
  if (!provider.accountKey && !provider.accountEmail) return null;
  return (state.settings?.codexManagedAccounts || []).find((account) => {
    if (account.enabled === false) return false;
    return accountIdentityApi.codexAccountMatchesProvider(account, provider);
  }) || null;
}

function codexActiveAccountMatchesProvider(provider) {
  return accountIdentityApi.codexAccountMatchesProvider(state.codexActiveAccount, provider);
}

function codexAccountsShareIdentity(left, right) {
  if (!left || !right) return false;
  const leftKey = String(left.accountKey || '').trim();
  const rightKey = String(right.accountKey || '').trim();
  if (leftKey && rightKey) return leftKey === rightKey;
  const leftEmail = String(left.email || left.accountEmail || '').trim().toLowerCase();
  const rightEmail = String(right.email || right.accountEmail || '').trim().toLowerCase();
  return Boolean(leftEmail && rightEmail && leftEmail === rightEmail);
}

// The account THIS device's Codex app/CLI is signed into is a purely local fact:
// the local device's own record for it carries a live (non-managed) sourceDetail.
// Read it from the local device's RAW limits, not the cross-device aggregate:
// aggregateLimits() keeps one record per account by freshness, so after sync the
// selected codex row can belong to a remote device signed into a *different*
// account. Reading the aggregate would move the active marker onto that remote
// login, or drop it entirely when every selected row is 'managed'. Legacy stats
// without per-device rows fall back to the aggregate (localDeviceLimitsProviders
// returns null there), mirroring localProviderStatus().
function localLiveCodexProvider() {
  return accountIdentityApi.localLiveCodexProvider(state.stats, state.settings?.deviceId || '');
}

function codexActiveAccountFromStats() {
  const provider = localLiveCodexProvider();
  if (!provider) return null;
  return {
    id: codexSwitchAccountForProvider(provider)?.id || '',
    email: provider.accountEmail || '',
    accountKey: provider.accountKey || '',
    accountLabel: provider.accountLabel || ''
  };
}

function clearCodexPendingActiveAccount() {
  if (state.codexPendingActiveAccountTimer) {
    clearTimeout(state.codexPendingActiveAccountTimer);
    state.codexPendingActiveAccountTimer = null;
  }
  state.codexPendingActiveAccount = null;
  state.codexPendingActiveAccountUntil = 0;
}

function scheduleCodexPendingActiveAccountExpiry() {
  if (state.codexPendingActiveAccountTimer) clearTimeout(state.codexPendingActiveAccountTimer);
  const delay = Math.max(0, state.codexPendingActiveAccountUntil - Date.now());
  state.codexPendingActiveAccountTimer = setTimeout(() => {
    state.codexPendingActiveAccountTimer = null;
    applyCodexActiveAccountFromStats();
    renderHomeIfVisible();
    renderCodexAccounts();
    renderSettingsSummaries();
    maybeUpdateBarsIcon();
  }, delay);
}

function setCodexPendingActiveAccount(account) {
  if (!account) {
    clearCodexPendingActiveAccount();
    return;
  }
  state.codexPendingActiveAccount = account;
  state.codexPendingActiveAccountUntil = Date.now() + CODEX_PENDING_ACTIVE_GRACE_MS;
  scheduleCodexPendingActiveAccountExpiry();
}

function applyCodexOptimisticActiveAccount(account) {
  if (!account) return;
  setCodexPendingActiveAccount(account);
  state.codexActiveAccount = account;
}

function applyCodexActiveAccountFromStats() {
  const activeAccount = codexActiveAccountFromStats();
  if (state.codexPendingActiveAccount) {
    const pendingAccount = state.codexPendingActiveAccount;
    if (activeAccount && codexAccountsShareIdentity(pendingAccount, activeAccount)) {
      clearCodexPendingActiveAccount();
      state.codexActiveAccount = activeAccount;
      return;
    }
    if (Date.now() < state.codexPendingActiveAccountUntil) {
      state.codexActiveAccount = pendingAccount;
      return;
    }
    clearCodexPendingActiveAccount();
  }
  state.codexActiveAccount = activeAccount;
}

function clearCodexResetForecastRetryTimer() {
  if (state.codexResetForecastRetryTimer) clearTimeout(state.codexResetForecastRetryTimer);
  state.codexResetForecastRetryTimer = null;
}

function renderCodexResetForecastUpdate() {
  if (state.breakdown !== 'limits') return null;
  const surface = visibleStatsSurface();
  if (surface === 'main') renderHomeIfVisible();
  else if (!surface) statsRenderScheduler.request();
  return surface;
}

async function refreshCodexResetForecast(options = {}) {
  if (state.settings?.codexResetForecastEnabled !== true || !window.tokenMonitor.getCodexResetForecast) return;
  if (state.codexResetForecastBusy) return;
  clearCodexResetForecastRetryTimer();
  state.codexResetForecastBusy = true;
  state.codexResetForecastRequestedAt = Date.now();
  try {
    state.codexResetForecast = await window.tokenMonitor.getCodexResetForecast({ force: options.force === true });
  } catch (error) {
    state.codexResetForecast = {
      status: 'unavailable',
      checkedAt: new Date().toISOString(),
      error: error.message
    };
  } finally {
    state.codexResetForecastBusy = false;
    if (renderCodexResetForecastUpdate() === 'main') maybeFetchCodexResetForecast();
  }
}

function maybeFetchCodexResetForecast() {
  if (state.settings?.codexResetForecastEnabled !== true) {
    clearCodexResetForecastRetryTimer();
    return;
  }
  const nowMs = Date.now();
  const retryAfterMs = Number(state.codexResetForecast?.retryAfterMs);
  const refreshMs = Number.isFinite(retryAfterMs) && retryAfterMs > 0
    ? retryAfterMs
    : (state.codexResetForecast?.error ? 30 * 1000 : 15 * 60 * 1000);
  const checkedAtMs = Date.parse(state.codexResetForecast?.checkedAt || '');
  const fallbackBaseMs = Number(state.codexResetForecastRequestedAt || nowMs);
  const baseMs = Number.isFinite(checkedAtMs) ? checkedAtMs : fallbackBaseMs;
  const remainingMs = Math.max(0, baseMs + refreshMs - nowMs);
  if (state.codexResetForecastBusy) return;
  if (!state.codexResetForecast || remainingMs <= 0) {
    clearCodexResetForecastRetryTimer();
    void refreshCodexResetForecast();
  } else if (!state.codexResetForecastRetryTimer) {
    state.codexResetForecastRetryTimer = setTimeout(() => {
      state.codexResetForecastRetryTimer = null;
      if (state.breakdown === 'limits' && visibleStatsSurface() === 'main') {
        if (codexResetForecastExpired(state.codexResetForecast)) renderCodexResetForecastUpdate();
        maybeFetchCodexResetForecast();
      }
    }, remainingMs);
  }
}

function formatAgo(ms) {
  const { unit, value } = serviceStatusPresentationApi.agoBucket(ms);
  const key = `serviceStatus.ago${unit.charAt(0).toUpperCase()}${unit.slice(1)}`;
  return t(key, { n: value });
}

let contentReadySignaled = false;
let initialSettingsApplied = false;

function signalContentReady() {
  if (contentReadySignaled || !initialSettingsApplied || !state.settings || !state.stats) return;
  contentReadySignaled = true;
  window.tokenMonitor.signalContentReady?.();
}

function isSettingsPanelOpen() {
  return Boolean(els.settingsPanel && !els.settingsPanel.classList.contains('hidden'));
}

function isNativeWindowTransfer() {
  return globalThis[Symbol.for('token-monitor.window-view-state')]?.transferring === true;
}

function isRendererWindowHidden() {
  return document.hidden || !state.windowVisible;
}

function syncPluginLimitsDemand() {
  const surface = visibleStatsSurface();
  const home = state.breakdown === 'home';
  const bubble = surface === 'bubble' && (['limitsAllSessions', 'bars', 'barsSession', 'barsWeekly', 'barsAllSessions'].includes(state.settings?.floatingBubbleContent)
    || (state.settings?.floatingBubbleContent === 'custom' && trayLayoutApi.usesLimits(state.settings?.floatingBubbleCustomLayout)));
  void pluginBridge?.limitsDemand?.((home && surface === 'main' && !isSettingsPanelOpen()) || bubble)?.catch(error => console.warn('[plugins] Limits demand failed:', error));
}

function visibleStatsSurface() {
  return statsRenderSchedulerApi.visibleStatsSurface(
    isRendererWindowHidden(),
    state.floatingBubble.collapsed
  );
}

function isSettingsSurfaceVisible() {
  return !isRendererWindowHidden()
    && !state.floatingBubble.collapsed
    && isSettingsPanelOpen();
}

// Cleared when the panel closes, not when it opens: `syncSettingsForm()` runs on
// every settings write, so clearing on the open path would wipe the field the
// moment a filtered row's checkbox was ticked.
function resetSettingsListSearch() {
  state.toolSearchQuery = '';
  state.limitProviderSearchQuery = '';
  if (els.clientDisplaySearchInput) els.clientDisplaySearchInput.value = '';
  if (els.limitProviderSearchInput) els.limitProviderSearchInput.value = '';
}

function resetMainViewSettings() {
  state.homeLimitProvidersOpen = false;
}

function openSettingsPanel(section) {
  if (!els.settingsPanel) return;
  els.settingsPanel.classList.remove('hidden');
  els.shell.classList.add('settings-open');
  syncPluginLimitsDemand();
  resetMainViewSettings();
  state.untrackedWithDataProbed = null;
  syncSettingsForm();
  showSettingsSection(section === 'notch' ? 'window' : section);
  if (section === 'notch') displaySettings?.open('notch');
  els.shell.style.transform = 'translateZ(0)';
  requestAnimationFrame(() => { els.shell.style.transform = ''; });
}

function openViewFromTray(viewId) {
  if (viewId !== 'home') return;
  stopWindowShortcutRecording();
  resetSettingsListSearch();
  syncModeSelect?.close();
  syncContentForm?.closeHelp();
  appearanceColorPicker.close();
  displaySettings?.close();
  showSettingsSection();
  els.settingsPanel?.classList.add('hidden');
  els.shell.classList.remove('settings-open');
  state.untrackedWithDataProbed = null;
  syncPluginLimitsDemand();
  render();
}

function periodMenuButtons() {
  return Array.from(els.monthPeriodMenu?.querySelectorAll('[data-fixed-period]') || []);
}

function focusPeriodMenuButton(index) {
  const buttons = periodMenuButtons();
  if (!buttons.length) return;
  const target = buttons[Math.max(0, Math.min(buttons.length - 1, Number(index) || 0))];
  for (const button of buttons) button.tabIndex = button === target ? 0 : -1;
  target?.focus();
}

function setPeriodMenuOpen(open, { restoreFocus = false, focus = '' } = {}) {
  state.periodMenuOpen = Boolean(open);
  els.monthPeriodMenu?.closest('.titlebar')?.classList.toggle('period-menu-open', state.periodMenuOpen);
  els.monthPeriodMenu?.classList.toggle('hidden', !state.periodMenuOpen);
  if (state.periodMenuOpen) els.monthPeriodMenu?.showPopover();
  else els.monthPeriodMenu?.hidePopover();
  els.monthPeriodTab?.setAttribute('aria-expanded', String(state.periodMenuOpen));
  for (const button of periodMenuButtons()) {
    button.tabIndex = state.periodMenuOpen && button.classList.contains('is-current') ? 0 : -1;
  }
  if (state.periodMenuOpen && focus) {
    const buttons = periodMenuButtons();
    const current = Math.max(0, buttons.findIndex((button) => button.classList.contains('is-current')));
    focusPeriodMenuButton(focus === 'first' ? 0 : focus === 'last' ? buttons.length - 1 : current);
  }
  if (!state.periodMenuOpen && restoreFocus) els.monthPeriodTab?.focus();
}

function legacyMiddlePeriod() {
  return fixedPeriodRangesApi.slotForSelection(state.period) === 'month'
    ? fixedPeriodRangesApi.normalizeMonthMode(state.period)
    : fixedPeriodRangesApi.normalizeMonthMode(state.settings?.periodMonthMode);
}

function syncPeriodMenu() {
  const mode = legacyMiddlePeriod();
  for (const button of periodMenuButtons()) {
    const active = button.dataset.fixedPeriod === mode;
    button.classList.toggle('is-current', active);
    button.setAttribute('aria-checked', String(active));
    if (active) button.setAttribute('aria-current', 'true');
    else button.removeAttribute('aria-current');
    button.tabIndex = state.periodMenuOpen && active ? 0 : -1;
  }
}

// 主页已包含各账户读数。底栏按钮只负责打开独立仪表盘。
document.getElementById('dashboardButton').addEventListener('click', () => window.tokenMonitor.openDashboard());

function homeLimitDisplayMode() {
  const mode = state.settings?.homeLimitDisplayMode;
  return mode === 'text' || mode === 'bars' ? mode : 'rows';
}

function homeLimitShell(meta, count = 0) {
  const title = t('home.limits');
  const module = document.createElement('section');
  module.className = 'home-module home-module-limits';
  // The meta (the Limits mode) is part of what the module's numbers mean.
  module.setAttribute('aria-label', meta ? `${title}: ${meta}` : title);
  const head = document.createElement('div');
  head.className = 'home-module-head';
  const titleWrap = document.createElement('div');
  titleWrap.className = 'home-module-title-wrap';
  const label = document.createElement('span');
  label.className = 'home-module-label';
  label.textContent = title;
  titleWrap.append(label);
  const end = document.createElement('div');
  end.className = 'home-module-head-end';
  if (meta) {
    const metaText = document.createElement('span');
    metaText.className = 'home-module-meta';
    metaText.textContent = meta;
    end.append(metaText);
  }
  if (count > 0) {
    const toggle = document.createElement('button');
    toggle.type = 'button';
    toggle.className = 'home-limit-more';
    toggle.textContent = state.homeShowAll ? t('settings.list.group.collapse') : t('settings.list.group.showAll') + ' (' + count + ')';
    toggle.setAttribute('aria-expanded', String(state.homeShowAll));
    toggle.addEventListener('click', () => {
      state.homeShowAll = !state.homeShowAll;
      if (!state.homeShowAll) state.homeAccountKey = '';
      renderHome();
    });
    end.append(toggle);
  }
  head.append(titleWrap, end);
  const body = document.createElement('div');
  body.className = 'home-module-body';
  module.append(head, body);
  return { module, body };
}

function homeLimitRows() {
  const enabled = enabledLimitProviderSet();
  const providerOrder = state.settings?.homeLimitProviderOrder || state.settings?.limitProviderOrder;
  const providerOptions = limitProviderOrderApi.orderedLimitProviders(desktopLimitProviders(), providerOrder);
  const hasConfiguredOrder = Boolean(state.settings?.homeLimitProviderOrder);
  const isWindowHidden = (providerId, window) => limitUsageItemsApi.isLimitWindowHidden(
    state.settings?.limitProviderHiddenItems, providerId, window
  );
  // The row layout lists every window the user still shows; the classic Text /
  // Progress bars layouts keep their compact pick of at most two per account.
  // Hidden rows go first either way, so each pick sees only the shown ones.
  const compact = homeLimitDisplayMode() !== 'rows';
  return homeOverviewApi.homeLimitAccountsForProviders({
    providers: limitWindowsView.collapseWorkbuddyAccounts(desktopLimitRecords()).map((provider) => {
      // An install still carrying the retired `showCodexAdditionalLimits: false`
      // (its migration could not save) keeps the extra pools off Home too.
      const legacyHidden = (window) => provider.provider === 'codex' && window?.additional === true
        && state.settings?.showCodexAdditionalLimits === false;
      const shown = (provider.windows || []).filter((window) => !isWindowHidden(provider.provider, window) && !legacyHidden(window));
      return {
        ...provider,
        // The reset count follows the card's "Resets" usage item.
        resetCredits: limitUsageItemsApi.hiddenUsageItemSet(state.settings?.limitProviderHiddenItems, provider.provider).has('resets')
          ? null
          : provider.resetCredits,
        // Picks rank the raw readings; a reshaped reading must not change which
        // windows a compact layout keeps (Antigravity's spent weekly reset).
        windows: (compact
          ? limitProviderPresentationApi.limitProviderCompactWindows(provider, shown)
          : limitProviderPresentationApi.limitProviderHomeWindows(provider, shown)
        ).map((window) => limitProviderPresentationApi.limitProviderHomeWindow(provider, window, {
          formatCompact: (value) => formatCompact(value),
          windows: provider.windows || []
        }))
      };
    }),
    providerOptions,
    enabledProviderIds: Array.from(enabled),
    hiddenProviderIds: Array.from(hiddenHomeLimitProviderSet()),
    isWindowHidden,
    compact,
    colors: { ...clientColors, ...modelColors, factory: clientColors.droid },
    limit: Infinity,
    sort: hasConfiguredOrder ? 'configured' : 'remaining',
    orderedAccountProviders: [...new Set([...Object.keys(accountSlotLists), ...Object.keys(state.settings?.limitAccountPresentation || {})])],
    accountPlan: (provider, index, providerEntries) => limitWindowsView.limitAccountPlan(provider, {
      grouped: providerEntries.length > 1
    }),
    accountColor: (provider, id, fallbackColor) => (
      id === 'thirdparty'
        ? limitProviderPresentationApi.thirdPartyAdapterVisual(provider, fallbackColor).color
        : id.startsWith('plugin:') ? limitProviderColor(id) : fallbackColor
    ),
    accountIcon: (provider, id) => (
      id === 'thirdparty'
        ? limitProviderPresentationApi.thirdPartyAdapterVisual(provider, clientColors.thirdparty).markId
        : id
    ),
    accountName: (provider, index, providerEntries) => {
      const id = String(provider?.provider || '').trim().toLowerCase();
      const option = providerOptions.find((entry) => entry.id === id);
      const providerTitle = option?.label || id;
      const showProviderTitle = state.settings?.showHomeLimitProviderNames === true || state.settings?.showToolIcons === false;
      // A provider's row count is its account count — except MiMo, whose two
      // products of one account are two rows. Names resolve over the same
      // logical-account grouping the Limits page groups by, so one account's
      // lanes are told apart by their product word alone and only several
      // accounts earn an account name.
      const accountCount = id === 'mimo'
        ? mimoAccountGroups(providerEntries).length
        : providerEntries.length;
      if (accountCount > 1) {
        const accountTitle = limitAccountTitle(id, provider, index, providerEntries);
        if (id === 'minimax' && !accountTitle) return providerTitle;
        return showProviderTitle ? `${providerTitle} · ${accountTitle}` : accountTitle;
      }
      if (id === 'mimo') {
        const product = mimoProductLabel(provider);
        if (product) return showProviderTitle ? `${providerTitle} · ${product}` : product;
      }
      return providerTitle;
    }
  });
}

function homeLimitWindowLabel(window, providerId = '', visibleWindows = []) {
  const providerLabel = limitProviderPresentationApi.limitProviderHomeWindowLabel(providerId, window);
  if (providerLabel) return providerLabel;
  if (providerId === 'codex' && window?.additional === true) {
    return limitWindowsView.codexAdditionalWindowLabel(window, visibleWindows.filter((candidate) => candidate?.additional === true));
  }
  const label = String(window?.label || '').trim();
  if (window?.kind === 'billing') {
    if (providerId === 'cursor' && label === 'Included usage') return t('home.limit.monthly');
    if (label) return label;
  }
  const key = {
    session: 'home.limit.session',
    daily: 'home.limit.daily',
    weekly: 'home.limit.weekly',
    billing: 'home.limit.billing',
    monthly: 'home.limit.monthly'
  }[window?.kind];
  if (!key) return window?.label;
  const period = t(key);
  // Every window is listed, so a second window of the same period (Claude's
  // Fable weekly, a Kimi model quota) keeps its own name beside the period.
  // A label that only restates the period marks the account's plain window.
  const generic = ['', 'session', '5-hour', '5h', 'daily', 'weekly', 'monthly', 'billing', period.toLowerCase()];
  const named = !generic.includes(label.toLowerCase());
  const sharesPeriod = visibleWindows.some((candidate) => candidate !== window && candidate?.kind === window.kind);
  return named && sharesPeriod ? `${label} ${period}` : period;
}

// The reset column reads as a countdown ("4h 26m") for every timed boundary,
// expiries included, so Home rows read alike; the full sentence ("Expires in
// 23d 1h") remains the accessible name and the Limits page keeps the wording.
// A provider's own description has no time to count down, so it stays as is.
function homeLimitResetText(window, nowMs = Date.now()) {
  const full = window?.resetsAt
    ? formatLimitBoundary(window) || ''
    : window?.resetDescription ? t('home.reset', { value: window.resetDescription }) : '';
  const remainingMs = full && window.resetsAt
    ? limitProviderPresentationApi.limitResetRemainingMs(window.resetsAt, nowMs)
    : null;
  return { text: remainingMs ? limitProviderPresentationApi.limitDurationText(remainingMs) : full, full };
}

// 两种主页布局共用同一展开入口。账单内容交给 Vue，统计推送时按账户键保留其 DOM。
function appendHomeAccount(body, item, row, account, windows) {
  item.dataset.provider = row.providerId;
  const open = state.homeAccountKey === row.key;
  const toggle = document.createElement('button');
  toggle.className = 'home-limit-toggle';
  toggle.type = 'button';
  toggle.setAttribute('aria-expanded', String(open));
  toggle.addEventListener('click', () => {
    state.homeAccountKey = state.homeAccountKey === row.key ? '' : row.key;
    renderHome();
  });
  toggle.append(account);
  item.append(toggle);
  if (open) {
    const detail = document.createElement('div');
    detail.id = 'quotaContent';
    detail.dataset.key = row.key;
    detail.dataset.domIsland = 'quota';
    toggle.setAttribute('aria-controls', detail.id);
    item.append(detail);
  } else {
    toggle.append(windows);
  }
  body.append(item);
}

function renderHomeLimitModule() {
  const all = homeLimitRows();
  const limit = state.settings?.homeLimitAccountCount ?? 3;
  const selected = all.findIndex(row => row.key === state.homeAccountKey);
  if (selected < 0) state.homeAccountKey = '';
  if (selected >= limit) state.homeShowAll = true;
  if (all.length <= limit) state.homeShowAll = false;
  const rows = state.homeShowAll ? all : all.slice(0, limit);
  const showUsed = Boolean(state.settings?.showLimitUsed);
  if (rows.length === 0) {
    const providerOrder = state.settings?.homeLimitProviderOrder || state.settings?.limitProviderOrder;
    const awaitingFirstData = homeOverviewApi.homeLimitsAwaitingFirstData({
      providers: desktopLimitRecords(),
      providerOptions: limitProviderOrderApi.orderedLimitProviders(desktopLimitProviders(), providerOrder),
      enabledProviderIds: Array.from(enabledLimitProviderSet()),
      hiddenProviderIds: Array.from(hiddenHomeLimitProviderSet())
    });
    const { module, body } = homeLimitShell(t(awaitingFirstData ? 'home.limitsInitializing' : 'home.noLimits'));
    if (awaitingFirstData && state.mode !== 'sync') module.classList.add('is-pending');
    const list = document.createElement('div');
    list.className = 'ghost-list home-ghost-list home-ghost-list--limits';
    list.setAttribute('aria-hidden', 'true');
    list.append(homeGhostRow(), homeGhostRow());
    body.append(list);
    return module;
  }
  // Readings are bare percentages, so the heading says once which way they count.
  const { module, body } = homeLimitShell(t(showUsed ? 'settings.limits.barsUsed' : 'settings.limits.barsRemaining'), all.length > limit ? all.length : 0);
  // Low-limit colour is opt-in in every layout; the reading and meter length
  // already show how much is left.
  const highlightLow = state.settings?.showHomeLimitBars === true;
  function applyWarning(metric, value, remainingPercent) {
    if (!highlightLow) return;
    const warning = homeOverviewApi.limitWarning(remainingPercent);
    if (warning === 'exhausted') {
      value.classList.add('home-limit-value-critical');
      metric.classList.add('is-exhausted');
    } else if (warning === 'low') {
      value.classList.add('home-limit-value-low');
      metric.classList.add('is-low');
    }
  }
  const displayMode = homeLimitDisplayMode();
  if (displayMode !== 'rows') return renderClassicHomeLimits(module, body, rows, displayMode === 'bars', applyWarning);
  const vendorColors = homeVendorColorsEnabled();
  const nowMs = Date.now();
  for (const row of rows) {
    const item = document.createElement('div');
    item.className = 'home-limit-account';
    item.dataset.key = row.key;
    // Monochrome meters reveal the account's colour while it is hovered.
    item.style.setProperty('--home-vendor-color', homeVendorRevealColor(row.color));
    const account = document.createElement('div');
    account.className = 'home-limit-account-head';
    const mark = document.createElement('span');
    const pluginModule = state.pluginCatalog?.limits?.modules?.find(module => module.id === row.providerId);
    if (pluginModule) mark.append(window.TokenMonitorPluginViews.navigationIcon(document, pluginModule, 14));
    else applyHomeListMark(mark, homeLimitIcon(row.iconId || row.providerId || row.key), 'rgba(var(--overlay-rgb), 0.5)');
    const name = document.createElement('span');
    name.className = 'home-list-name';
    name.textContent = row.name;
    if (row.resetCount) {
      // Spare full resets belong to the account, so they sit beside its name.
      const title = document.createElement('span');
      title.className = 'home-limit-account-title';
      // A reset glyph and the count; the full phrase is its accessible name.
      const resets = document.createElement('span');
      resets.className = 'home-limit-resets';
      resets.setAttribute('role', 'img');
      resets.setAttribute('aria-label', t('home.limitResets', { count: row.resetCount }));
      const glyph = document.createElement('span');
      glyph.className = 'home-limit-resets-icon';
      glyph.setAttribute('aria-hidden', 'true');
      const count = document.createElement('span');
      count.className = 'home-limit-resets-count';
      count.textContent = String(row.resetCount);
      resets.append(glyph, count);
      title.append(name, resets);
      account.append(mark, title);
    } else {
      account.append(mark, name);
    }
    if (row.plan) {
      const plan = document.createElement('span');
      plan.className = 'home-limit-plan';
      plan.textContent = row.plan;
      plan.setAttribute('aria-label', row.plan);
      account.append(plan);
    }
    // One row per window, on columns the whole card shares: name, reset,
    // meter, reading. Rows look the same however many windows an account has.
    const windows = document.createElement('div');
    windows.className = 'home-limit-windows';
    for (const window of row.windows) {
      const metric = document.createElement('div');
      metric.className = 'home-limit-window';
      metric.dataset.key = `${window.kind}:${window.label || ''}`;
      const label = document.createElement('span');
      label.className = 'home-limit-window-label';
      label.textContent = homeLimitWindowLabel(window, row.providerId, row.windows);
      metric.append(label);
      // Identifies the window across refreshes so a change can animate; the
      // label is already unique within its account.
      metric.setAttribute('data-limit-motion-key', `${row.key}\0${row.name}\0${label.textContent}`);
      if (window.resetsAt) metric.setAttribute('data-limit-reset-at', String(window.resetsAt));
      // The reset sits beside the name it belongs to.
      const reset = homeLimitResetText(window, nowMs);
      if (reset.text) {
        const resetText = document.createElement('span');
        resetText.className = 'home-limit-reset';
        resetText.textContent = reset.text;
        if (reset.full !== reset.text) {
          // A plain span cannot carry a name, so the shortened countdown is
          // exposed as an image of its full wording, like the reset count.
          resetText.setAttribute('role', 'img');
          resetText.setAttribute('aria-label', reset.full);
        }
        metric.append(resetText);
      }
      const value = document.createElement('span');
      value.className = 'home-list-value';
      value.textContent = window.value || formatHomeLimitWindowValue(window, showUsed);
      const remainingPercent = optionalFiniteNumber(window.remainingPercent);
      const fixedValue = Boolean(window.value) || isCreditsWindow(window);
      if (remainingPercent != null) metric.setAttribute('data-limit-remaining-percent', String(remainingPercent));
      const readingPercent = fixedValue ? null : limitFillPercent(window.remainingPercent, window.usedPercent, showUsed);
      // Only a plain percentage reading rolls; plan states and amounts stay put.
      if (readingPercent != null && value.textContent === formatPercent(readingPercent)) {
        value.setAttribute('data-limit-motion-value', String(readingPercent));
        value.setAttribute('data-limit-motion-text', value.textContent);
      }
      applyWarning(metric, value, remainingPercent);
      // An untouched window needs no attention, so it steps back.
      if (remainingPercent === 100 && !fixedValue) metric.classList.add('is-untouched');
      let reading = value;
      const info = limitWindowsView.limitDetailInfoNode(window.detailEntries);
      if (info) {
        reading = document.createElement('span');
        reading.className = 'home-limit-window-value';
        reading.append(value, info);
      }
      // Money and fixed labels retain a remaining meter; only percentage
      // labels follow the global used/remaining display preference.
      const meterPercent = window.showMeter !== false ? remainingPercent : null;
      if (meterPercent != null) {
        // A groove whose fill brightens toward a lit tail. The ghost is the
        // just-used chunk while it drains (limits/homeMotion.js).
        const track = document.createElement('div');
        track.className = 'home-limit-track';
        const percentUsed = showUsed && !fixedValue;
        const fillPercent = Math.max(0, Math.min(100, limitFillPercent(meterPercent, null, percentUsed)));
        track.setAttribute('data-limit-fill', String(fillPercent));
        track.style.setProperty('--home-limit-fill', `${fillPercent}%`);
        if (vendorColors) {
          track.style.setProperty('--home-limit-bar', row.color);
          track.style.setProperty('--home-limit-tail', row.color);
        }
        const meter = document.createElement('div');
        meter.className = 'home-limit-meter';
        meter.setAttribute('aria-hidden', 'true');
        const ghost = document.createElement('span');
        ghost.className = 'home-limit-ghost';
        const fill = document.createElement('span');
        fill.className = 'home-limit-fill';
        meter.append(ghost, fill);
        const tip = document.createElement('span');
        tip.className = 'home-limit-tip';
        tip.setAttribute('aria-hidden', 'true');
        track.append(meter, tip);
        // The notch marks where an even pace through the window would be now;
        // a fill short of it (or past it, in used mode) is running fast.
        const pace = fixedValue ? null : homeOverviewApi.limitWindowPaceRemainingPercent(window, nowMs);
        if (pace != null) {
          const pacePercent = percentUsed ? 100 - pace : pace;
          track.classList.add('has-pace');
          track.style.setProperty('--home-limit-pace', `${pacePercent}%`);
          const tick = document.createElement('span');
          tick.className = 'home-limit-pace';
          tick.setAttribute('aria-hidden', 'true');
          track.append(tick);
          // No standing caption: it read as clutter under every card.
          track.setAttribute('aria-description', t(percentUsed ? 'home.limitPace.used' : 'home.limitPace.remaining'));
        }
        metric.append(track, reading);
      } else {
        reading.classList.add('home-limit-reading-wide');
        metric.append(reading);
      }
      windows.append(metric);
    }
    appendHomeAccount(body, item, row, account, windows);
  }
  return module;
}

// The classic layouts' label, for their compact pick.
function classicHomeLimitWindowLabel(window, providerId = '', visibleWindows = []) {
  const compactLabel = limitProviderPresentationApi.limitProviderCompactWindowLabel(providerId, window, visibleWindows);
  if (compactLabel) return compactLabel;
  if (window?.kind === 'billing') {
    const label = String(window?.label || '').trim();
    if (providerId === 'cursor' && label === 'Included usage') return t('home.limit.monthly');
    if (label) return label;
  }
  const key = {
    session: 'home.limit.session',
    daily: 'home.limit.daily',
    weekly: 'home.limit.weekly',
    billing: 'home.limit.billing',
    monthly: 'home.limit.monthly'
  }[window.kind];
  if (key) return t(key);
  return window.label;
}

// The earlier Home layouts, kept as choices: each account's compact pick of
// windows sits two to a row, a reading beside its name and the reset
// underneath, with or without a meter.
function renderClassicHomeLimits(module, body, rows, showBars, applyWarning) {
  module.classList.add('home-module-limits-classic');
  const showUsed = Boolean(state.settings?.showLimitUsed);
  for (const row of rows) {
    const item = document.createElement('div');
    item.className = 'home-limit-account';
    item.dataset.key = row.key;
    const account = document.createElement('div');
    account.className = 'home-limit-account-head';
    const mark = document.createElement('span');
    const pluginModule = state.pluginCatalog?.limits?.modules?.find(module => module.id === row.providerId);
    if (pluginModule) mark.append(window.TokenMonitorPluginViews.navigationIcon(document, pluginModule, 14));
    else applyHomeListMark(mark, homeLimitIcon(row.iconId || row.providerId || row.key), 'rgba(var(--overlay-rgb), 0.5)');
    const name = document.createElement('span');
    name.className = 'home-list-name';
    name.textContent = row.name;
    account.append(mark, name);
    if (row.plan) {
      const plan = document.createElement('span');
      plan.className = 'home-limit-plan';
      plan.textContent = row.plan;
      plan.setAttribute('aria-label', row.plan);
      account.append(plan);
    }
    const windows = document.createElement('div');
    windows.className = showBars ? 'home-limit-windows home-limit-windows-bars' : 'home-limit-windows';
    for (const window of row.windows) {
      const metric = document.createElement('div');
      metric.className = 'home-limit-window';
      metric.dataset.key = `${window.kind}:${window.label || ''}`;
      if (window.fullWidth) metric.classList.add('home-limit-window-wide');
      const line = document.createElement('div');
      line.className = 'home-limit-window-line';
      const label = document.createElement('span');
      label.className = 'home-limit-window-label';
      label.textContent = classicHomeLimitWindowLabel(window, row.providerId, row.windows);
      const value = document.createElement('span');
      value.className = 'home-list-value';
      value.textContent = window.value || formatHomeLimitWindowValue(window, showUsed);
      const remainingPercent = optionalFiniteNumber(window.remainingPercent);
      applyWarning(metric, value, remainingPercent);
      const info = limitWindowsView.limitDetailInfoNode(window.detailEntries);
      if (info) {
        const right = document.createElement('span');
        right.className = 'home-limit-window-value';
        right.append(value, info);
        line.append(label, right);
      } else {
        line.append(label, value);
      }
      metric.append(line);
      // Money and fixed labels retain a remaining meter; only percentage
      // labels follow the global used/remaining display preference.
      if (showBars && window.showMeter !== false && remainingPercent != null) {
        const fillPercent = limitFillPercent(remainingPercent, null, showUsed && !isCreditsWindow(window) && !window.value);
        const tone = window.kind === 'session' || window.kind === 'daily' ? 0.95 : 0.68;
        const meter = limitWindowsView.limitMeterNode(row.color, fillPercent, tone);
        meter.setAttribute('aria-hidden', 'true');
        metric.append(meter);
      }
      const resetLabel = window.resetsAt
        ? formatLimitBoundary(window) || ''
        : window.resetDescription ? t('home.reset', { value: window.resetDescription }) : '';
      if (resetLabel) {
        const resetText = document.createElement('span');
        resetText.className = 'home-limit-reset';
        const periodLabel = limitProviderPresentationApi.limitProviderCompactWindowPeriodLabel(row.providerId, window, row.windows);
        resetText.textContent = periodLabel ? `${periodLabel} · ${resetLabel}` : resetLabel;
        metric.append(resetText);
      }
      windows.append(metric);
    }
    appendHomeAccount(body, item, row, account, windows);
  }
  return module;
}

function homeNearBlackColor(color) {
  const raw = String(color || '').replace('#', '');
  if (!/^[0-9a-f]{6}$/i.test(raw)) return false;
  const [r, g, b] = [0, 2, 4].map((i) => parseInt(raw.slice(i, i + 2), 16) / 255);
  return 0.2126 * r + 0.7152 * g + 0.0722 * b < 0.12;
}

// Home is monochrome unless vendor colours are switched on: list marks and
// limit meters share one neutral ink, and colour is left to status
// (exhausted, nearly out).
function homeVendorColorsEnabled() {
  return state.settings?.homeVendorColors === true;
}

// The colour a limit account reveals on hover in monochrome (and already shows
// with vendor colours on). Near-black brand colours (Grok, Copilot) read as a
// gap on a dark panel, so they take the theme ink instead.
function homeVendorRevealColor(color) {
  return homeNearBlackColor(color) ? 'rgba(var(--overlay-rgb), 0.55)' : color;
}

// An empty module keeps its shape: static ghosts of its real rows (same
// classes, so they keep the live geometry) stand in for the content, and the
// head's meta says why. Only data that is still on its way pulses; settled
// emptiness stays still, so a ghost never promises content that is not coming.

function ghostCell(className, child) {
  const cell = document.createElement('span');
  cell.className = className;
  if (child) cell.append(child);
  return cell;
}

function ghostBar(size) {
  return ghostCell(`ghost-bar is-${size}`);
}

function homeGhostRow() {
  const row = document.createElement('div');
  const mark = ghostCell('home-list-mark');
  const value = ghostCell('home-list-value', ghostBar('num'));
  row.className = 'home-limit-account is-ghost';
  const head = document.createElement('div');
  head.className = 'home-limit-account-head';
  head.append(mark, ghostCell('home-list-name', ghostBar('name')));
  const windows = document.createElement('div');
  windows.className = 'home-limit-windows';
  const limitWindow = document.createElement('div');
  limitWindow.className = 'home-limit-window';
  const track = document.createElement('div');
  track.className = 'home-limit-track';
  limitWindow.append(ghostCell('home-limit-window-label', ghostBar('label')), ghostCell('home-limit-reset'), track, value);
  windows.append(limitWindow);
  row.append(head, windows);
  return row;
}

const rendererDom = window.TokenMonitorDomReconcile.create({ nodesFor: node => pluginContent?.nodesFor(node) || [] });

function renderHome() {
  // 只替换账户列表，保留同一滚动区内 Vue 管理的签到和定时设置。
  const limits = document.getElementById('homeLimits');
  if (!limitViewAvailable()) {
    state.homeAccountKey = '';
    window.tokenMonitor.setQuotaTarget(null);
    const locale = currentLocale();
    if (els.homePanel.querySelector('.home-empty')?.lang === locale) return;
    const empty = document.createElement('div');
    empty.className = 'home-empty';
    empty.lang = locale;
    const title = document.createElement('div');
    title.className = 'home-empty-title';
    title.textContent = t('home.noLimits');
    const action = document.createElement('button');
    action.type = 'button';
    action.className = 'home-empty-action';
    action.dataset.manage = 'connections';
    action.textContent = window.tokenMonitor.accountsLabel();
    action.addEventListener('click', () => window.tokenMonitor.openAccounts());
    empty.append(title, action);
    limits.replaceChildren(empty);
    return;
  }
  const limitMotion = homeLimitMotion.capture(els.homePanel);
  const current = els.homePanel.querySelector('.home-module-limits');
  const node = rendererDom.reconcile(current, renderHomeLimitModule());
  if (node !== current) limits.replaceChildren(node);
  window.tokenMonitor.setQuotaTarget(node.querySelector('#quotaContent'), state.settings?.limitProviderHiddenItems);
  homeLimitMotion.animate(els.homePanel, limitMotion, { entry: state.animateBarsFromZero });
}

function setRendererSettings(next) {
  const animationChanged = tokenNumberAnimationApi.normalize(state.settings?.tokenNumberAnimation)
    !== tokenNumberAnimationApi.normalize(next.tokenNumberAnimation);
  const restoringPeriodTabs = state.settings?.periodTabOrder?.length && !next.periodTabOrder?.length;
  state.settings = next;
  if (next.periodTabOrder?.length) ensureVisiblePeriod(next.periodTabOrder);
  else if (restoringPeriodTabs && fixedPeriodRangesApi.slotForSelection(state.period) === 'month') {
    const defaultPeriod = fixedPeriodRangesApi.normalizeMonthMode(next.periodMonthMode);
    setPeriod(defaultPeriod);
  }
  if (animationChanged) {
    pluginViewHost?.refreshMotion();
    cancelNumberAnimation();
    numberAnimValue = state.currentTotal;
    els.totalTokens.textContent = formatNumber(state.currentTotal);
    updateTotalCompact(state.currentTotal);
  }
}

function render() {
  renderAppContent();
  // Composition supplies current native anchors/context below. Do not dispatch
  // an extra update with the previous composition options first.
  pluginViewHost?.refreshContext({ includeContent: false });
  renderMainPluginContent();
}

function isMainPluginContentVisible(settingsOpen = isSettingsPanelOpen()) {
  return !settingsOpen && visibleStatsSurface() === 'main';
}

function renderNavigationPluginContent() {
  if (isMainPluginContentVisible()) {
    pluginContent?.render('main.navigation.content', els.viewSwitcher, { surface: 'page', navigate: openViewFromTray });
  }
}

function renderMainPluginContent() {
  if (!pluginContent) return;
  const settingsOpen = isSettingsPanelOpen();
  const visible = isMainPluginContentVisible(settingsOpen);
  mainPluginContentRestoreBreakdown = settingsOpen ? state.breakdown : null;
  const target = `main.${state.breakdown}.content`;
  pluginContent.retain(visible ? [target, 'main.navigation.content'] : []);
  if (!visible || state.breakdown.startsWith('plugin:')) return;
  const native = els.homePanel;
  pluginContent.render(target, native, {
    surface: 'page', period: state.period, source: state.settings?.hubMode, stats: state.stats,
    navigate: openViewFromTray
  });
}

function renderAppContent() {
  const surface = visibleStatsSurface();
  if (surface !== 'main') {
    if (!surface) statsRenderScheduler.request();
    return;
  }
  const pluginPage = pluginMainPages?.render(pluginPageOptions(), state.breakdown) || false;
  els.shell.classList.toggle('plugin-page-mode', pluginPage);
  if (pluginPage) {
    cancelNumberAnimation();
    els.homePanel.classList.add('hidden');
    els.shell.classList.remove('home-mode');
    renderNavigationPluginContent(); signalContentReady();
    return;
  }
  syncLiveTokenRateFooterState();
  renderNavigationPluginContent();
  const period = state.stats?.periods?.[state.period];
  if (!period) {
    cancelNumberAnimation();
    els.totalTokens.textContent = '—';
    updateTotalCompact(0);
    setTotalCost(0, 0, false);
  } else {
    const nextTotal = Number(period.totalTokens || 0);
    const totalChanged = nextTotal !== state.currentTotal;
    if (state.suppressInitialNumberAnimation) {
      cancelNumberAnimation();
      numberAnimValue = nextTotal;
      els.totalTokens.textContent = formatNumber(nextTotal);
      updateTotalCompact(nextTotal);
      state.suppressInitialNumberAnimation = false;
    } else if (totalChanged) {
      const animationFrom = numberAnimHandle ? numberAnimValue : state.currentTotal;
      // Count-up keeps a stable font throughout its intermediate values. Digit
      // roll measures the old layout before fitting its destination, so geometry
      // and font scaling finish together without a second jump on cleanup.
      if (tokenNumberAnimationApi.normalize(state.settings?.tokenNumberAnimation) !== 'roll') {
        const widest = formatNumber(nextTotal).length >= formatNumber(animationFrom).length ? nextTotal : animationFrom;
        els.totalTokens.textContent = formatNumber(widest);
        updateTotalCompact(nextTotal);
      }
      animateTotalNumber(els.totalTokens, animationFrom, nextTotal, state.periodMotionActive ? 800 : 1000,
        { synchronized: state.periodMotionActive });
      pulseLiveDot();
    } else if (!headlineNumberIsAnimatingTo(nextTotal)) {
      cancelNumberAnimation();
      numberAnimValue = nextTotal;
      els.totalTokens.textContent = formatNumber(nextTotal);
      updateTotalCompact(nextTotal);
    }
    state.currentTotal = nextTotal;
    setTotalCost(period.costUsd || 0, period.unpricedTokens);
  }
  renderTokenRate();
  if (!state.refreshBusy && !state.refreshFeedbackTimer) setRefreshButtonState('idle');
  els.shell.classList.add('home-mode');
  els.homePanel.classList.remove('hidden');
  renderHome();
  renderFloatingBubbleContent();
  signalContentReady();
}

function setStatus(text, isError = false) {
  els.status.textContent = text;
  els.status.classList.toggle('error', isError);
}

const STREAM_REASON_KEYS = {
  unauthorized: 'settings.sync.offline.unauthorized',
  refused: 'settings.sync.offline.refused',
  timeout: 'settings.sync.offline.timeout',
  dns: 'settings.sync.offline.dns',
  unreachable: 'settings.sync.offline.unreachable',
  server_error: 'settings.sync.offline.serverError',
  disconnected: 'settings.sync.offline.disconnected',
  network: 'settings.sync.offline.network'
};

function streamFailureText(failure) {
  if (!failure || !failure.reason) return '';
  // Only render reasons that come from the stream classifier. Local-collector
  // statuses (e.g. 'collecting') can land in streamFailure during client→local
  // fallback; mapping those to a sync error would be a false "Connection failed".
  const key = STREAM_REASON_KEYS[failure.reason];
  if (!key) return '';
  const base = t(key);
  return failure.detail ? `${base} (${failure.detail})` : base;
}

function statusTextFor(mode, connected) {
  if (mode === 'sync' && state.settings?.hubMode === 'icloud') {
    return String(state.icloudStatus?.state || '').toLowerCase() === 'available'
      ? 'iCloud'
      : 'Waiting…';
  }
  if (mode === 'sync') return connected ? 'Live' : 'Offline';
  if (mode === 'local') return connected ? 'Local' : 'Collecting…';
  return 'Starting…';
}

function liveDotTitle(mode, connected) {
  if (mode === 'sync') {
    if (state.settings?.hubMode === 'icloud') {
      const status = String(state.icloudStatus?.state || 'waiting');
      return status === 'available'
        ? t('settings.sync.icloudAvailable')
        : t('settings.sync.icloudWaiting');
    }
    if (connected) return t('status.hubStreamLive');
    const reason = streamFailureText(state.streamFailure);
    return reason ? `${t('status.hubStreamOffline')}: ${reason}` : t('status.hubStreamOffline');
  }
  if (mode === 'local') return connected ? 'Local collector running' : 'Local collector starting…';
  return 'Idle';
}

function setLiveDot(connected) {
  els.liveDot.classList.toggle('live', Boolean(connected));
  els.liveDot.setAttribute('aria-label', liveDotTitle(state.mode, connected));
  if (!connected) for (const animation of els.liveDot.getAnimations()) animation.cancel();
}

// A single opacity cue acknowledges fresh data without animating a shadow or
// forcing layout to restart a CSS animation.
function pulseLiveDot() {
  const dot = els.liveDot;
  if (!dot || !dot.classList.contains('live') || prefersReducedMotion() || isRendererWindowHidden()) return;
  for (const animation of dot.getAnimations()) animation.cancel();
  dot.animate([{ opacity: 0.4 }, { opacity: 1 }], {
    duration: 420,
    easing: 'cubic-bezier(0.22, 1, 0.36, 1)'
  });
}

function refreshButtonIdleTitle() {
  const action = t('refreshButton.label');
  return state.stats?.updatedAt
    ? `${action} · ${t('refreshButton.refreshedAt', { time: formatTime(state.stats.updatedAt) })}`
    : action;
}

function clearRefreshButtonFeedbackTimer() {
  if (!state.refreshFeedbackTimer) return;
  clearTimeout(state.refreshFeedbackTimer);
  state.refreshFeedbackTimer = null;
}

function setRefreshButtonState(status = 'idle') {
  if (!els.refreshButton) return;
  els.refreshButton.classList.toggle('is-refreshing', status === 'refreshing');
  els.refreshButton.classList.toggle('is-refreshed', status === 'refreshed');
  els.refreshButton.classList.toggle('is-refresh-error', status === 'error');
  els.refreshButton.disabled = status === 'refreshing';
  if (status === 'refreshing') {
    els.refreshButton.setAttribute('aria-label', t('refreshButton.refreshing'));
    els.refreshButton.setAttribute('aria-busy', 'true');
  } else if (status === 'refreshed') {
    els.refreshButton.setAttribute('aria-label', t('refreshButton.refreshed'));
    els.refreshButton.setAttribute('aria-busy', 'false');
  } else if (status === 'error') {
    els.refreshButton.setAttribute('aria-label', t('refreshButton.failed'));
    els.refreshButton.setAttribute('aria-busy', 'false');
  } else {
    els.refreshButton.setAttribute('aria-label', refreshButtonIdleTitle());
    els.refreshButton.removeAttribute('aria-busy');
  }
}

function settleRefreshButtonState(status) {
  clearRefreshButtonFeedbackTimer();
  setRefreshButtonState(status);
  state.refreshFeedbackTimer = setTimeout(() => {
    state.refreshFeedbackTimer = null;
    setRefreshButtonState('idle');
  }, REFRESH_BUTTON_FEEDBACK_MS);
}

async function refreshStats(options = {}) {
  const feedback = options.feedback === true;
  if (feedback) {
    if (state.refreshBusy) return;
    state.refreshBusy = true;
    clearRefreshButtonFeedbackTimer();
    setRefreshButtonState('refreshing');
  }
  try {
    const nextStats = await window.tokenMonitor.getStats(options);
    state.stats = nextStats;
    observeDisplayLiveTokenRates(nextStats);
    if (typeof signalHibernateRevealIfReady === 'function') signalHibernateRevealIfReady();
    applyCodexActiveAccountFromStats();
    statsRenderScheduler.request();
    maybeUpdateBarsIcon({ coalesceLiveRate: options.streamCache === true });
    if (feedback) settleRefreshButtonState('refreshed');
  } catch (error) {
    // The dot colour shows the offline state and the reason lives in the
    // live-dot tooltip + sync settings line, so keep the header status pill
    // hidden instead of surfacing the raw hub error (e.g. a 404 HTML page).
    console.log(`[refresh] getStats failed: ${error.message}`);
    if (!isRendererWindowHidden() && !state.floatingBubble.collapsed) {
      setStatus(statusTextFor(state.mode, state.streamConnected));
    }
    if (feedback) settleRefreshButtonState('error');
  } finally {
    if (feedback) state.refreshBusy = false;
  }
}

function publishViewState() {
  window.tokenMonitor.setViewState?.({ period: state.period, breakdown: state.breakdown });
}

function setPeriod(period) {
  const next = normalizeInitialViewValue(period, viewPeriodValues, state.period);
  if (next === state.period) {
    publishViewState();
    return false;
  }
  state.period = next;
  publishViewState();
  return true;
}

function restartTimer() {
  const interval = state.streamConnected
    ? 5 * 60 * 1000
    : Number(state.settings?.refreshMs || 15000);
  // Local pushes can arrive every few seconds. Keep the existing deadline so
  // they cannot indefinitely postpone the fallback read from the Hub.
  if (state.refreshTimer && state.refreshTimerIntervalMs === interval) return;
  if (state.refreshTimer) clearInterval(state.refreshTimer);
  state.refreshTimerIntervalMs = interval;
  // Only this periodic fallback may reuse fresh stream data instead of downloading.
  state.refreshTimer = setInterval(() => refreshStats({ streamCache: true }), interval);
}

function clamp(value, min, max) {
  return Math.max(min, Math.min(max, Number(value)));
}

function initFooterActionDisclosure() {
  const actions = els.utilityActions?.closest('.footer-update-actions');
  if (!actions) return;
  // The footer group's width changes on every frame of the update's margin
  // transition. Observe it so an open card follows both motion and instant
  // reduced-motion changes without a permanent animation-frame loop.
  const anchorObserver = new ResizeObserver(() => {
    if (els.appUpdatePopover.matches(':popover-open')) positionAppUpdatePopover();
  });
  anchorObserver.observe(actions);
  window.addEventListener('pagehide', () => anchorObserver.disconnect(), { once: true });
  const reveal = () => actions.classList.add('is-disclosed');
  const hide = () => actions.classList.remove('is-disclosed');
  els.utilityActions.addEventListener('pointerenter', reveal);
  actions.addEventListener('pointerleave', () => {
    if (!actions.querySelector(':focus-visible')) hide();
  });
  actions.addEventListener('focusin', (event) => {
    if (event.target.matches(':focus-visible') && els.utilityActions.contains(event.target)) reveal();
  });
  actions.addEventListener('focusout', (event) => {
    if (!actions.contains(event.relatedTarget) && !actions.matches(':hover')) hide();
  });
  window.addEventListener('blur', () => hide());
}

function applyControlLayout(swapSettingsAndRefresh) {
  const footerSlot = document.getElementById('footerActionSlot');
  if (!footerSlot || !els.utilityActions) return;
  footerSlot.appendChild(els.utilityActions);
  els.utilityActions.classList.toggle('is-swapped', swapSettingsAndRefresh);
  if (swapSettingsAndRefresh) {
    els.utilityActions.append(els.settingsButton, els.refreshButton);
  } else {
    els.utilityActions.append(els.refreshButton, els.settingsButton);
  }
}

function resolveMainWindowFonts(settings) {
  return fontSettingsApi.resolveEffectiveFontSettings(settings, state.settings?.fontContext);
}

function applyFontSettings(settings) {
  const source = { ...(state.settings || {}), ...(settings || {}) };
  const root = document.documentElement.style;
  const { interfaceFont, displayFont } = resolveMainWindowFonts(source);
  document.documentElement.dataset.textSize = fontSettingsApi.normalizeTextSize(source.textSize);
  root.setProperty('--ui-text-scale', String(fontSettingsApi.textScaleForSize(source.textSize)));
  root.setProperty('--ui-font', interfaceFont);
  root.setProperty('--display-font', displayFont);
}

function applyAppearanceSettings(settings) {
  glassRenderingApi.applyNativeMaterialClasses(nativeMaterialState);
  const frosted = settings && 'frosted' in settings ? settings.frosted : state.settings?.frosted;
  glassRenderingApi.applyFrostedSurface(frosted);
  const opacity = glassRenderingApi.renderedGlassOpacity(settings, {
    platform: state.appInfo?.platform,
    userAgent: navigator.userAgent
  });
  const depth = frosted ? 0 : (glassRenderingApi.usesNativeMaterial(nativeMaterialState) ? 32 : clamp(settings?.glassBlur ?? 0, 0, 100)) / 100;
  const systemGlassDisabled = settings?.systemGlass === false;
  const isWindows = navigator.userAgent.toLowerCase().includes('windows');
  const isMac = navigator.userAgent.includes('Macintosh');
  const windowsGlass = windowsGlassApi.appearanceState(settings, {
    isWindows,
    osRelease: state.appInfo?.osRelease,
    appliedBackdrop: settings?.windowsAppliedBackdrop ?? state.settings?.windowsAppliedBackdrop
  });
  const macGlass = macBackdropApi.appearanceState(settings, {
    liquidGlassSupported: nativeMaterialState.liquidGlassSupported
  });
  document.documentElement.style.setProperty('--glass-alpha', frosted ? 'var(--surface-alpha)' : opacity.toFixed(2));
  const imageOpacity = clamp(Number(settings?.backgroundImageOpacity ?? defaultAppearance.backgroundImageOpacity), 0, 100) / 100;
  document.documentElement.style.setProperty('--background-image-alpha', imageOpacity.toFixed(2));
  document.documentElement.style.setProperty('--line-alpha', (0.1 + depth * 0.09).toFixed(3));
  document.documentElement.style.setProperty('--line-strong-alpha', (0.18 + depth * 0.14).toFixed(3));
  document.documentElement.style.setProperty('--control-alpha', (0.03 + depth * 0.045).toFixed(3));
  document.documentElement.classList.toggle('system-glass-disabled', systemGlassDisabled);
  const nativeMaterial = glassRenderingApi.usesNativeMaterial(nativeMaterialState);
  const nativeTint = nativeMaterialState.type === 'liquid-glass';
  els.glassOpacityRow?.classList.toggle('hidden', nativeTint || !!frosted);
  els.blurInput.closest('.settings-slider-item').classList.toggle('hidden', !!frosted);
  document.getElementById('frostedControls').classList.toggle('hidden', !frosted);
  for (const [key, mode] of nativeGlassTintSettings) {
    const active = nativeTint && macGlass.backdropMode === mode;
    els[`${key}Row`]?.classList.toggle('hidden', !active);
    for (const control of [els[`${key}Input`], els[`${key}Reset`]]) {
      if (control) control.disabled = !active;
    }
  }
  for (const control of [els.glassInput, els.blurInput, els.resetGlassButton, els.resetDepthButton]) {
    if (control) control.disabled = nativeMaterial;
  }
  for (const note of [els.glassInputNote, els.blurInputNote]) {
    if (note) note.classList.toggle('hidden', !nativeMaterial);
  }
  els.windowsBackdropRow?.classList.toggle('hidden', !windowsGlass.showBackdropControl);
  if (els.windowsBackdropInput) {
    els.windowsBackdropInput.value = windowsGlass.backdropMode;
    if (!els.windowsBackdropInput.value) els.windowsBackdropInput.value = 'acrylic';
  }
  if (els.windowsBackdropNote) {
    const accentFallback = windowsGlass.showAccentNote
      && (settings?.windowsBackdropFallback ?? state.settings?.windowsBackdropFallback) === true;
    els.windowsBackdropNote.textContent = accentFallback ? t('settings.appearance.windowsBackdropFallback') : '';
    els.windowsBackdropNote.classList.toggle('error', accentFallback);
    els.windowsBackdropNote.classList.toggle('hidden', !accentFallback);
  }
  els.macBackdropRow?.classList.toggle('hidden', !macGlass.showBackdropControl);
  // The dock's own style overrides System Glass either way, so its selectors
  // stay available on every macOS and Windows; material pushes land here too.
  els.edgeDockMacBackdropRow?.classList.toggle('hidden', !isMac);
  syncEdgeDockMacBackdropInput(settings);
  syncNotchStyleInput(settings);
  els.edgeDockWindowsBackdropRow?.classList.toggle('hidden', !isWindows);
  if (els.macBackdropInput) els.macBackdropInput.value = macGlass.backdropMode;
  applyReduceMotionPreference(settings?.reduceMotion);
  applyFontSettings(settings);
  // Only full settings objects carry themeColors; glass/zoom preview patches
  // omit it, so we must not wipe theme overrides mid-slider-drag.
  if (settings && 'themeColors' in settings) {
    const key = themePresetsApi.themePaletteKey(settings, nativeMaterialState.colorScheme);
    const changed = key !== activeThemeKey;
    if (changed) {
      appearanceColorPicker.close();
      // A picker write may still be queued for the previous palette.
      els.themeColorGrid?.replaceChildren();
      activeThemeKey = key;
    }
    applyThemeColors(themePresetsApi.themePalette(settings, key), frosted);
    if (changed) {
      invalidateThemeCodeFeedback();
      buildAppearanceColorControls(true);
      renderSettingsSummaries();
    }
  }
  els.liveDot.style.display = (settings?.showLiveDot !== false) ? '' : 'none';
  renderLiveTokenRate();
  els.shell.classList.toggle('desktop-mode', settings?.windowBehavior === 'desktop');
  els.shell.classList.toggle('title-icon-only', settings?.titleIconOnly === true);
  const trayMode = settings && 'trayMode' in settings
    ? settings.trayMode === true
    : state.settings?.trayMode === true;
  els.shell.classList.toggle('tray-mode', trayMode);
  if (settings && ('settingsInTitlebar' in settings || 'trayMode' in settings)) {
    applyControlLayout(settings.settingsInTitlebar === true);
  }
  let isMacLegacyRadius = false;
  if (!isWindows && state.appInfo?.platform === 'darwin' && state.appInfo?.osRelease) {
    // macOS Tahoe (macOS 26) is Darwin 25. Older macOS versions (like 14, 15) use a ~12px native vibrancy radius.
    const major = parseInt(state.appInfo.osRelease.split('.')[0], 10);
    if (major < 25) isMacLegacyRadius = true;
  }

  document.documentElement.classList.remove('is-windows-glass'); // cleanup old class
  document.body.classList.remove('is-windows-glass');
  
  document.documentElement.classList.toggle('is-windows', isWindows);
  document.documentElement.classList.toggle('windows-glass-square', windowsGlass.squareCorners);
  document.body.classList.toggle('is-windows', isWindows);
  
  document.documentElement.classList.toggle('is-mac-legacy', isMacLegacyRadius);
  document.body.classList.toggle('is-mac-legacy', isMacLegacyRadius);
  syncBackgroundImageStatus();
  updateTitleFit();
}

let backgroundImageActive = false;
let backgroundImageBusy = false;
let backgroundImageError = false;
let backgroundImageRequest = 0;
let backgroundImageObjectUrl = null;

function syncBackgroundImageStatus() {
  if (els.backgroundImageStatus) {
    els.backgroundImageStatus.textContent = t(backgroundImageError
      ? 'settings.appearance.backgroundImageError'
      : backgroundImageActive
        ? (nativeMaterialState.reducedTransparency || nativeMaterialState.type === 'opaque'
          ? 'settings.appearance.backgroundImageAccessibilityHidden'
          : nativeMaterialState.type === 'liquid-glass'
            ? 'settings.appearance.backgroundImageNativeOverlay'
            : 'settings.appearance.backgroundImageActive')
        : 'settings.appearance.backgroundImageNone');
  }
  els.clearBackgroundImageButton?.classList.toggle('hidden', !backgroundImageActive);
  els.backgroundImageOpacityRow?.classList.toggle('hidden', !backgroundImageActive);
  if (els.chooseBackgroundImageButton) els.chooseBackgroundImageButton.disabled = backgroundImageBusy;
  if (els.clearBackgroundImageButton) els.clearBackgroundImageButton.disabled = backgroundImageBusy;
}

function applyBackgroundImage(bytes) {
  // The PNG is carried over IPC as bytes and shown through a blob: URL. A
  // data: URL is not an option: Blink silently truncates CSS values set via
  // setProperty() at 2 MiB, which corrupted the url("data:...") value and made
  // larger saved images render as nothing at all.
  const buffer = bytes instanceof Uint8Array && bytes.byteLength > 0 ? bytes : null;
  backgroundImageActive = buffer !== null;
  if (backgroundImageObjectUrl) {
    URL.revokeObjectURL(backgroundImageObjectUrl);
    backgroundImageObjectUrl = null;
  }
  if (backgroundImageActive) {
    backgroundImageObjectUrl = URL.createObjectURL(new Blob([buffer], { type: 'image/png' }));
    els.shell.style.setProperty('--custom-background-image', `url("${backgroundImageObjectUrl}")`);
  } else {
    els.shell.style.removeProperty('--custom-background-image');
  }
  els.shell.classList.toggle('has-custom-background', backgroundImageActive);
  backgroundImageError = false;
  syncBackgroundImageStatus();
}

async function loadBackgroundImage() {
  const request = ++backgroundImageRequest;
  try {
    const bytes = await window.tokenMonitor.getBackgroundImage();
    if (request === backgroundImageRequest) applyBackgroundImage(bytes);
  } catch (_) {
    if (request !== backgroundImageRequest) return;
    backgroundImageError = true;
    syncBackgroundImageStatus();
  }
}

async function changeBackgroundImage(clear = false) {
  if (backgroundImageBusy) return;
  backgroundImageBusy = true;
  backgroundImageRequest += 1;
  syncBackgroundImageStatus();
  try {
    if (clear) {
      await window.tokenMonitor.clearBackgroundImage();
      applyBackgroundImage(null);
    } else {
      const result = await window.tokenMonitor.chooseBackgroundImage();
      if (!result?.canceled && result?.bytes) applyBackgroundImage(result.bytes);
    }
  } catch (_) {
    backgroundImageError = true;
    syncBackgroundImageStatus();
  } finally {
    backgroundImageBusy = false;
    syncBackgroundImageStatus();
  }
}

const themePresetsApi = window.TokenMonitorThemePresets;
let themeCodeFeedbackGeneration = 0;
let appliedThemeOverrides = {};
let activeThemeKey = 'themeColors';
// Snapshot of the canonical brand colours, taken before any override is
// applied. clientColors is mutated in place (other modules hold the same
// reference), so this is the source of truth for "reset to brand".
const BRAND_VENDOR_COLORS = vendorPresentationApi.vendorColors();

function appearanceSummary() {
  const theme = themePresetsApi.themePalette(state.settings, activeThemeKey);
  const vendor = themePresetsApi.normalizeOverrides(state.settings?.vendorColors, Object.keys(BRAND_VENDOR_COLORS));
  const presetId = matchingThemePresetId(theme);
  const presetLabel = presetId ? t(`settings.appearance.preset.${presetId}`) : t('settings.appearance.custom');
  const customVendors = Object.keys(vendor).length;
  if (customVendors > 0) {
    return t('settings.summary.appearance', { theme: presetLabel, vendors: customVendors });
  }
  return presetLabel;
}

// Recognize shipped palettes.
function matchingThemePresetId(overrides) {
  const resolved = themePresetsApi.mergeThemeColors(overrides);
  for (const preset of themePresetsApi.THEME_PRESETS) {
    if (themePresetsApi.INTERFACE_COLOR_KEYS.every((k) => resolved[k] === preset.colors[k])) return preset.id;
  }
  return null;
}

function applyThemeColors(overrides, frosted = state.settings?.frosted) {
  appliedThemeOverrides = themePresetsApi.normalizeOverrides(overrides, themePresetsApi.INTERFACE_COLOR_KEYS);
  const root = document.documentElement.style;
  for (const { name, value } of themePresetsApi.themeCssVarEntries(appliedThemeOverrides, frosted)) {
    if (value) root.setProperty(name, value);
    else root.removeProperty(name);
  }
  renderFloatingBubbleContent();
}

function applyVendorColorOverrides(overrides) {
  const merged = themePresetsApi.mergeVendorColors(BRAND_VENDOR_COLORS, overrides);
  window.TokenMonitorUsageCharts.applyVendorColors(merged);
}

// Current resolved palette value for an interface colour key.
function resolvedThemeColor(key) {
  return appliedThemeOverrides[key] || themePresetsApi.DEFAULT_THEME[key];
}

function buildAppearanceColorControls(paletteChanged = false) {
  renderThemePresetChips();
  renderThemeColorGrid();
  renderVendorColorList();
  if (els.themeCodeInput && (paletteChanged || document.activeElement !== els.themeCodeInput)) {
    const code = themePresetsApi.encodeThemeCode(themePresetsApi.themePalette(state.settings, activeThemeKey));
    if (els.themeCodeInput.value !== code) {
      els.themeCodeInput.value = code;
      invalidateThemeCodeFeedback();
    }
  }
}

function renderThemePresetChips() {
  if (!els.themePresetChips) return;
  const automatic = state.settings?.macGlassFollowSystem !== false;
  const activeId = automatic ? 'system' : state.settings?.pluginAuthorSkin ? null : matchingThemePresetId(state.settings?.themeColors);
  // Rebuilding drops focus; return it to the chip a keyboard user just pressed.
  const focused = document.activeElement;
  const focusedId = focused && els.themePresetChips.contains(focused) ? focused.dataset?.presetId : null;
  els.themePresetChips.innerHTML = '';
  for (const preset of [{ id: 'system' }, ...themePresetsApi.THEME_PRESETS]) {
    const chip = document.createElement('button');
    chip.type = 'button';
    chip.className = 'theme-preset-chip';
    chip.classList.toggle('active', preset.id === activeId);
    chip.setAttribute('aria-pressed', String(preset.id === activeId));
    chip.dataset.presetId = preset.id;
    const dot = document.createElement('span');
    dot.className = preset.id === 'system' ? 'theme-preset-system-icon' : 'theme-preset-dot';
    if (preset.colors) dot.style.background = preset.swatch || preset.colors.accent;
    const label = document.createElement('span');
    label.textContent = t(preset.id === 'system' ? 'settings.appearance.followSystem' : `settings.appearance.preset.${preset.id}`);
    chip.append(dot, label);
    chip.addEventListener('click', () => queueAppearanceColorChange(() => selectThemePreset(preset.id)));
    els.themePresetChips.appendChild(chip);
    if (preset.id === focusedId) chip.focus();
  }
  // Skins from active plugins sit beside the built-in presets; applying one
  // writes ordinary theme colours, so it survives the plugin being removed.
  for (const plugin of state.pluginCatalog?.plugins || []) {
    if (plugin.status !== 'active') continue;
    for (const skin of plugin.skins || []) {
      const colors = themePresetsApi.mergeThemeColors({ ...state.settings?.themeColors, ...skin.colors });
      const chip = document.createElement('button');
      chip.type = 'button';
      chip.className = 'theme-preset-chip theme-preset-chip-plugin';
      chip.dataset.pluginSkin = JSON.stringify(skin);
      // A skin without interface colours leaves Follow system on; both stay selected.
      const active = state.settings?.pluginAuthorSkin?.ref === skin.ref && (!automatic || !Object.keys(skin.colors || {}).length);
      chip.classList.toggle('active', active);
      chip.setAttribute('aria-pressed', String(active));
      chip.setAttribute('aria-description', t('settings.plugins.skinFrom', { name: plugin.name }));
      const dot = document.createElement('span');
      dot.className = 'theme-preset-dot';
      dot.style.background = colors.accent;
      const label = document.createElement('span');
      label.textContent = skin.name;
      chip.append(dot, label);
      chip.addEventListener('click', () => void applyAppearancePluginSkin(skin, chip));
      els.themePresetChips.appendChild(chip);
    }
  }
}

function renderAppearanceColorRows(container, keys, { rowClass, nameClass, resetLabel, nameFor, colorFor, hasOverride, preview, save, reset }) {
  if (!container) return;
  const existing = new Map([...container.children].map(row => [row.dataset.colorKey, row]));
  for (const key of keys) {
    let row = existing.get(key);
    if (!row) {
      row = document.createElement('div');
      row.className = rowClass;
      row.dataset.colorKey = key;
      const name = document.createElement('span');
      name.className = nameClass;
      const swatch = document.createElement('button');
      swatch.type = 'button';
      swatch.className = 'color-picker-swatch';
      swatch.setAttribute('aria-haspopup', 'dialog');
      swatch.setAttribute('aria-controls', 'appearanceColorPicker');
      swatch.setAttribute('aria-expanded', 'false');
      swatch.addEventListener('click', event => appearanceColorPicker.open({
        button: swatch, name: name.textContent, preview: value => preview(key, value), save: value => save(key, value)
      }, event.detail === 0));
      const resetButton = document.createElement('button');
      resetButton.type = 'button';
      resetButton.className = 'settings-reset-button';
      resetButton.addEventListener('click', () => queueAppearanceColorChange(() => reset(key)));
      const heading = document.createElement('span');
      heading.className = 'settings-reset-heading';
      heading.append(name, resetButton);
      row.append(heading, swatch);
      container.appendChild(row);
    }
    const [heading, swatch] = row.children;
    const [name, resetButton] = heading.children;
    const label = nameFor(key);
    name.textContent = label;
    swatch.setAttribute('aria-label', label);
    resetButton.setAttribute('aria-label', t(resetLabel));
    syncSettingResetVisibility(resetButton, swatch, !hasOverride(key));
    appearanceColorPicker.setSwatch(swatch, colorFor(key));
  }
}

// Colours a reset restores: the scheme's preset when following the system,
// otherwise the built-in theme the manual palette started from.
function themeBaseColors(slot) {
  const id = slot === 'themeColors' ? themePresetsApi.normalizeThemeBase(state.settings?.themeBase) : slot === 'macGlassDarkColors' ? 'dark' : 'light';
  return themePresetsApi.THEME_PRESETS.find(preset => preset.id === id).colors;
}

// Stored manual palettes keep only the keys that differ from Classic, so the
// palette tracks default changes for untouched colours.
function storedThemeColors(colors) {
  const next = {};
  for (const key of themePresetsApi.INTERFACE_COLOR_KEYS) {
    if (colors[key] !== themePresetsApi.DEFAULT_THEME[key]) next[key] = colors[key];
  }
  return next;
}

function renderThemeColorGrid() {
  const slot = activeThemeKey;
  const saved = themePresetsApi.mergeThemeColors(themePresetsApi.themePalette(state.settings, slot));
  const base = themeBaseColors(slot);
  renderAppearanceColorRows(els.themeColorGrid, ['bg', 'text', 'muted', 'accent', 'chart'], {
    rowClass: 'color-picker-row', nameClass: 'color-picker-name', resetLabel: 'settings.appearance.resetColor',
    nameFor: key => t(`settings.appearance.color.${key}`), colorFor: key => saved[key],
    hasOverride: key => saved[key] !== base[key],
    preview: (key, value) => previewThemeColor(slot, key, value),
    save: (key, value) => saveThemeColor(slot, key, value),
    reset: key => resetThemeColor(slot, key)
  });
}

function renderVendorColorList() {
  const overrides = currentVendorOverrides();
  renderAppearanceColorRows(els.vendorColorList, themePresetsApi.orderedVendorIds(BRAND_VENDOR_COLORS), {
    rowClass: 'vendor-color-row', nameClass: 'vendor-color-name', resetLabel: 'settings.appearance.resetBrand',
    nameFor: id => id === 'default' ? t('settings.appearance.vendorDefault') : themePresetsApi.vendorLabel(id),
    colorFor: id => overrides[id] || BRAND_VENDOR_COLORS[id],
    hasOverride: id => Object.hasOwn(overrides, id),
    preview: previewVendorColor, save: saveVendorColor, reset: resetVendorColor
  });
}

function queueAppearanceColorChange(write) {
  appearanceColorPicker.close();
  return appearanceColorPicker.enqueue(write);
}

function currentThemeOverrides(slot) {
  return themePresetsApi.normalizeOverrides(state.settings?.[slot], themePresetsApi.INTERFACE_COLOR_KEYS);
}

function currentVendorOverrides() {
  return themePresetsApi.normalizeOverrides(state.settings?.vendorColors, Object.keys(BRAND_VENDOR_COLORS));
}

function previewThemeColor(slot, key, value) {
  if (!themePresetsApi.isValidHex(value)) return;
  const next = { ...currentThemeOverrides(slot), [key]: themePresetsApi.normalizeHex(value) };
  appearancePreview = { ...appearancePreview, [slot]: next };
  applyThemeColors(themePresetsApi.themePalette({ ...state.settings, [slot]: next }, slot));
  window.tokenMonitor.previewAppearance?.(appearancePreview).catch?.(() => {});
}

async function saveThemeColor(slot, key, value) {
  if (!themePresetsApi.isValidHex(value)) return;
  const next = { ...currentThemeOverrides(slot), [key]: themePresetsApi.normalizeHex(value) };
  await commitThemeColors(next, false, slot);
}

async function resetThemeColor(slot, key) {
  const { [key]: _reset, ...rest } = currentThemeOverrides(slot);
  const next = slot === 'themeColors'
    ? storedThemeColors({ ...themePresetsApi.mergeThemeColors(rest), [key]: themeBaseColors(slot)[key] })
    : rest;
  await commitThemeColors(next, false, slot);
}

async function selectThemePreset(presetId) {
  if (presetId === 'system') {
    await saveSettings({ macGlassFollowSystem: true });
    return;
  }
  const preset = themePresetsApi.THEME_PRESETS.find((p) => p.id === presetId);
  if (!preset) return;
  await saveSettings({ macGlassFollowSystem: false, themeBase: preset.id, themeColors: storedThemeColors(preset.colors), pluginSkinRef: null });
}

async function commitThemeColors(overrides, resetPluginStyle = false, slot = 'themeColors') {
  state.settings[slot] = overrides;
  // A manual palette equal to a built-in theme becomes that theme, so the
  // highlighted chip and the reset target never disagree.
  const presetId = slot === 'themeColors' ? matchingThemePresetId(overrides) : null;
  if (presetId) state.settings.themeBase = presetId;
  applyThemeColors(themePresetsApi.themePalette(state.settings, activeThemeKey));
  buildAppearanceColorControls();
  renderSettingsSummaries();
  await saveSettings({ [slot]: overrides, ...(presetId ? { themeBase: presetId } : {}), ...(resetPluginStyle && slot === 'themeColors' ? { pluginSkinRef: null } : {}) });
}

function showThemeCodeStatus(key, type = '') {
  if (!els.themeCodeStatus) return;
  els.themeCodeStatus.textContent = t(key);
  els.themeCodeStatus.classList.toggle('success', type === 'success');
  els.themeCodeStatus.classList.toggle('error', type === 'error');
}

function clearThemeCodeStatus() {
  if (!els.themeCodeStatus) return;
  els.themeCodeStatus.textContent = '';
  els.themeCodeStatus.classList.remove('success', 'error');
}

function invalidateThemeCodeFeedback() {
  themeCodeFeedbackGeneration += 1;
  clearThemeCodeStatus();
  return themeCodeFeedbackGeneration;
}

function themeCodeFeedbackIsCurrent(generation, code) {
  return generation === themeCodeFeedbackGeneration && els.themeCodeInput?.value === code;
}

async function applyThemeCodeFromInput() {
  const generation = invalidateThemeCodeFeedback();
  const parsed = themePresetsApi.decodeThemeCode(els.themeCodeInput?.value);
  if (!parsed.ok) {
    const key = parsed.reason === 'unsupportedVersion'
      ? 'settings.appearance.themeCodeUnsupported'
      : 'settings.appearance.themeCodeInvalid';
    showThemeCodeStatus(key, 'error');
    return;
  }
  els.themeCodeInput.value = parsed.code;
  const slot = activeThemeKey;
  await queueAppearanceColorChange(() => commitThemeColors(parsed.colors, false, slot));
  if (themeCodeFeedbackIsCurrent(generation, parsed.code)) {
    showThemeCodeStatus('settings.appearance.themeCodeApplied', 'success');
  }
}

async function pasteAndApplyThemeCode() {
  const generation = invalidateThemeCodeFeedback();
  const code = els.themeCodeInput?.value;
  let text;
  try {
    text = await navigator.clipboard.readText();
  } catch (_) {
    if (!themeCodeFeedbackIsCurrent(generation, code)) return;
    showThemeCodeStatus('settings.appearance.themeCodeCopyFailed', 'error');
    return;
  }
  if (!themeCodeFeedbackIsCurrent(generation, code)) return;
  const trimmed = (text || '').trim();
  if (els.themeCodeInput) els.themeCodeInput.value = trimmed;
  await applyThemeCodeFromInput();
}

async function copyCurrentThemeCode() {
  const generation = invalidateThemeCodeFeedback();
  const code = themePresetsApi.encodeThemeCode(themePresetsApi.themePalette(state.settings, activeThemeKey));
  els.themeCodeInput.value = code;
  const copied = await copyToClipboard(code);
  if (!themeCodeFeedbackIsCurrent(generation, code)) return;
  showThemeCodeStatus(
    copied ? 'settings.appearance.themeCodeCopied' : 'settings.appearance.themeCodeCopyFailed',
    copied ? 'success' : 'error'
  );
}

function previewVendorColor(id, value) {
  if (!themePresetsApi.isValidHex(value)) return;
  const next = { ...currentVendorOverrides(), [id]: themePresetsApi.normalizeHex(value) };
  applyVendorColorOverrides(next);
  render();
}

async function saveVendorColor(id, value) {
  if (!themePresetsApi.isValidHex(value)) return;
  const next = { ...currentVendorOverrides(), [id]: themePresetsApi.normalizeHex(value) };
  await commitVendorColors(next);
}

async function resetVendorColor(id) {
  const next = { ...currentVendorOverrides() };
  delete next[id];
  await commitVendorColors(next);
}

async function commitVendorColors(overrides) {
  state.settings.vendorColors = overrides;
  applyVendorColorOverrides(overrides);
  render();
  buildAppearanceColorControls();
  renderSettingsSummaries();
  await saveSettings({ vendorColors: overrides });
}

function currentWindowBehavior(source = state.settings) {
  if (WINDOW_BEHAVIOR_VALUES.includes(source?.windowBehavior)) return source.windowBehavior;
  return source?.alwaysOnTop ? 'floating' : 'normal';
}

function nextWindowBehavior(mode) {
  const index = WINDOW_BEHAVIOR_VALUES.indexOf(mode);
  return WINDOW_BEHAVIOR_VALUES[(index + 1) % WINDOW_BEHAVIOR_VALUES.length] || 'floating';
}

function syncWindowBehaviorControls() {
  const mode = currentWindowBehavior();
  const next = nextWindowBehavior(mode);
  els.windowBehaviorInput.value = mode;
  els.pinButton.textContent = WINDOW_BEHAVIOR_ICONS[mode] || WINDOW_BEHAVIOR_ICONS.normal;
  els.pinButton.classList.toggle('active', mode !== 'normal');
  const title = t('settings.windowBehavior.buttonTitle', {
    current: t(`settings.windowBehavior.${mode}`),
    next: t(`settings.windowBehavior.${next}`)
  });
  els.pinButton.setAttribute('aria-label', title);
  // Windows-only, and only meaningful while the widget is pinned above apps:
  // the other modes never sit over the taskbar in the first place.
  const taskbarOptionApplies = state.appInfo?.platform === 'win32' && mode === 'floating';
  els.keepAboveTaskbarRow?.classList.toggle('hidden', !taskbarOptionApplies);
  if (els.keepAboveTaskbarInput) els.keepAboveTaskbarInput.checked = state.settings?.keepAboveTaskbar === true;
}

function syncWindowShortcutStatus() {
  const note = els.windowToggleShortcutNote;
  const value = els.windowToggleShortcutValue;
  const clearButton = els.windowToggleShortcutClearButton;
  if (!note || !value) return;
  const shortcut = normalizeWindowToggleShortcutValue(state.settings?.windowToggleShortcut);
  // The value pill doubles as the record button, so its empty state is the action ("Record"), not "Off".
  const display = windowShortcutApi.formatWindowToggleShortcut(shortcut, t('settings.shortcut.record'), state.appInfo?.platform);
  const status = state.settings?.windowToggleShortcutStatus?.state || (shortcut ? 'unregistered' : 'off');
  value.classList.toggle('recording', state.recordingWindowShortcut);
  value.textContent = state.recordingWindowShortcut ? t('settings.shortcut.recording') : display;
  value.setAttribute('aria-description', t('settings.shortcut.record'));
  if (clearButton) clearButton.disabled = !shortcut && !state.recordingWindowShortcut;
  note.classList.toggle('error', state.windowShortcutInvalid || (Boolean(shortcut) && status !== 'registered'));
  if (state.recordingWindowShortcut) {
    note.textContent = state.windowShortcutInvalid ? t('settings.display.windowShortcutInvalid') : t('settings.display.windowShortcutListening');
  } else if (!shortcut) {
    note.textContent = t('settings.display.windowShortcutNote');
  } else if (status === 'registered') {
    // The value pill already shows the active shortcut; repeating it here reads as clutter.
    note.textContent = t('settings.display.windowShortcutNote');
  } else {
    note.textContent = t('settings.display.windowShortcutConflict', {
      shortcut: display
    });
  }
}

function stopWindowShortcutRecording() {
  if (!state.recordingWindowShortcut) return;
  state.recordingWindowShortcut = false;
  state.windowShortcutInvalid = false;
  window.removeEventListener('keydown', handleWindowShortcutRecordKey, true);
  syncWindowShortcutStatus();
}

function startWindowShortcutRecording() {
  if (state.recordingWindowShortcut) return;
  state.recordingWindowShortcut = true;
  state.windowShortcutInvalid = false;
  window.addEventListener('keydown', handleWindowShortcutRecordKey, true);
  syncWindowShortcutStatus();
}

async function setWindowToggleShortcut(shortcut) {
  stopWindowShortcutRecording();
  await saveSettings({ windowToggleShortcut: shortcut });
}

function handleWindowShortcutRecordKey(event) {
  if (!state.recordingWindowShortcut) return;
  event.preventDefault();
  event.stopPropagation();
  const result = windowShortcutApi.windowToggleShortcutFromEvent(event, navigator.platform);
  if (result.action === 'cancel') {
    stopWindowShortcutRecording();
    return;
  }
  if (result.action === 'clear') {
    setWindowToggleShortcut('').catch(() => {});
    return;
  }
  if (result.action === 'record') {
    setWindowToggleShortcut(result.shortcut).catch(() => {});
    return;
  }
  state.windowShortcutInvalid = true;
  syncWindowShortcutStatus();
}

function applyFloatingBubbleState(payload = {}, options = {}) {
  const wasCollapsed = state.floatingBubble.collapsed;
  const side = payload?.collapsed && ['left', 'right'].includes(payload.side) ? payload.side : null;
  state.floatingBubble = { collapsed: Boolean(side), side };
  syncPluginTrayDemand();
  syncPluginLimitsDemand();
  if (isRendererWindowHidden()) {
    statsRenderScheduler.request();
    return;
  }
  document.documentElement.classList.toggle('floating-bubble-collapsed-left', side === 'left');
  document.documentElement.classList.toggle('floating-bubble-collapsed-right', side === 'right');
  document.body.classList.toggle('floating-bubble-collapsed-left', side === 'left');
  document.body.classList.toggle('floating-bubble-collapsed-right', side === 'right');
  const title = t('floatingBubble.expand');
  if (els.floatingBubbleTab) {
    els.floatingBubbleTab.setAttribute('aria-label', title);
  }
  if (options.renderContent === false) return;
  if (wasCollapsed && !state.floatingBubble.collapsed) {
    if (isSettingsPanelOpen() && !isNativeWindowTransfer()) syncSettingsForm();
    renderStatsUpdate();
  } else {
    renderFloatingBubbleContent();
  }
}

const BUBBLE_CONTENT_VALUES = ['icon', 'tokens', 'cost', 'both', 'tokensMonth', 'costMonth', 'bothMonth', 'tokensAll', 'costAll', 'bothAll', 'limitsAllSessions', 'liveTokenRate', 'bars', 'barsSession', 'barsWeekly', 'barsAllSessions', 'custom'];
function normalizeTrayContentValue(value) {
  return BUBBLE_CONTENT_VALUES.includes(value) ? value : 'icon';
}

function normalizeWindowToggleShortcutValue(value) {
  return windowShortcutApi.normalizeWindowToggleShortcut(value);
}

const BUBBLE_CONTENT_MIN_W = 34;
const BUBBLE_CONTENT_HEIGHT = 34;
const BUBBLE_CONTENT_PAD_X = 10;
const BUBBLE_GENERATED_IMAGE_CSS_HEIGHT = 24;
let floatingBubbleRenderedBitmapHeight = null;

function currentFloatingBubbleBitmapHeight() {
  return window.TokenMonitorTrayComposer.floatingBubbleBitmapHeight(
    window.devicePixelRatio,
    BUBBLE_GENERATED_IMAGE_CSS_HEIGHT
  );
}

function floatingBubbleGeneratedColors() {
  const text = resolvedThemeColor('text');
  const rgb = themePresetsApi.hexToRgbTriplet(text);
  return {
    track: `rgba(${rgb}, 0.22)`,
    fill: `rgba(${rgb}, 0.92)`,
    text: `rgba(${rgb}, 0.92)`
  };
}

function renderFloatingBubbleContent() {
  if (visibleStatsSurface() !== 'bubble') return;
  const el = els.floatingBubbleContent;
  if (!el || !state.floatingBubble.collapsed) return;
  const mode = state.settings?.floatingBubbleContent || 'icon';
  if (window.TokenMonitorTrayText.isGeneratedTrayIconMode(mode)) {
    // The generated content is a raster image displayed at 24 CSS px. Match its
    // backing height to the current display scale so Chromium never has to
    // interpolate already-rasterized text on fractional or high-DPI displays.
    const bitmapHeight = currentFloatingBubbleBitmapHeight();
    const dataUrl = state.stats
      ? trayDataUrlForMode(mode, bitmapHeight, floatingBubbleGeneratedColors(), {
          contentOnly: mode === 'barsAllSessions' || mode === 'limitsAllSessions',
          providerContrastHalo: true,
          showProviderBadge: false,
          layout: mode === 'custom' ? state.settings?.floatingBubbleCustomLayout : undefined
        })
      : null;
    if (dataUrl) {
      el.classList.add('bars');
      const img = new Image();
      img.alt = '';
      // A data-URL image has no layout width until it loads; size once it does.
      img.addEventListener('load', reportFloatingBubbleSize, { once: true });
      img.src = dataUrl;
      el.replaceChildren(img);
      floatingBubbleRenderedBitmapHeight = bitmapHeight;
      return;
    }
    floatingBubbleRenderedBitmapHeight = null;
    el.classList.remove('bars');
    el.textContent = (state.stats && window.TokenMonitorTrayText.formatTrayText(state.stats, mode, currentCurrency(), compactTokenDisplayOptions())) || 'Σ';
  } else if (mode === 'icon') {
    floatingBubbleRenderedBitmapHeight = null;
    el.classList.remove('bars');
    el.textContent = 'Σ';
  } else {
    floatingBubbleRenderedBitmapHeight = null;
    el.classList.remove('bars');
    el.textContent = state.stats ? (window.TokenMonitorTrayText.formatTrayText(state.stats, mode, currentCurrency(), compactTokenDisplayOptions()) || '0') : '0';
  }
  reportFloatingBubbleSize();
}

function reportFloatingBubbleSize() {
  if (!state.floatingBubble.collapsed) return;
  const el = els.floatingBubbleContent;
  const mode = state.settings?.floatingBubbleContent || 'icon';
  // Height is constant; only the width tracks the content.
  let width = BUBBLE_CONTENT_MIN_W;
  if (mode !== 'icon' && el) {
    const pad = window.TokenMonitorTrayText.isGeneratedTrayIconMode(mode) ? 8 : BUBBLE_CONTENT_PAD_X * 2;
    width = Math.max(BUBBLE_CONTENT_MIN_W, Math.ceil(el.scrollWidth) + pad);
  }
  window.tokenMonitor.setFloatingBubbleCollapsedSize?.({ width, height: BUBBLE_CONTENT_HEIGHT });
}

function refreshFloatingBubbleBitmapForDeviceScale() {
  if (!state.floatingBubble.collapsed || !state.stats) return;
  const mode = state.settings?.floatingBubbleContent || 'icon';
  if (!window.TokenMonitorTrayText.isGeneratedTrayIconMode(mode)) return;
  // Moving the collapsed window between displays can change devicePixelRatio
  // without changing its CSS dimensions. Repaint only when the backing height
  // actually changes, which also avoids a size-report/resize loop.
  const bitmapHeight = currentFloatingBubbleBitmapHeight();
  if (bitmapHeight !== floatingBubbleRenderedBitmapHeight) renderFloatingBubbleContent();
}

const stopFloatingBubbleDeviceScaleWatcher = window.TokenMonitorTrayComposer.watchDeviceScaleChanges({
  matchMedia: typeof window.matchMedia === 'function' ? (query) => window.matchMedia(query) : null,
  getDevicePixelRatio: () => window.devicePixelRatio,
  onChange: refreshFloatingBubbleBitmapForDeviceScale
});
window.addEventListener('pagehide', stopFloatingBubbleDeviceScaleWatcher, { once: true });

const HOVER_REVEAL_DELAY_MS = 250;
const HOVER_COLLAPSE_GRACE_MS = 200;
let floatingBubbleHoverRevealTimer = null;
let floatingBubbleHoverCollapseTimer = null;
let suppressHoverRevealUntilReentry = false;

function floatingBubbleHoverMode() {
  return state.settings?.floatingBubbleTrigger === 'hover' && state.settings?.floatingBubbleEnabled === true;
}

function clearHoverRevealTimer() {
  if (floatingBubbleHoverRevealTimer) { clearTimeout(floatingBubbleHoverRevealTimer); floatingBubbleHoverRevealTimer = null; }
}

function clearHoverCollapseTimer() {
  if (floatingBubbleHoverCollapseTimer) { clearTimeout(floatingBubbleHoverCollapseTimer); floatingBubbleHoverCollapseTimer = null; }
}

function handleFloatingBubbleHoverEnter() {
  if (!floatingBubbleHoverMode() || !state.floatingBubble.collapsed || suppressHoverRevealUntilReentry) return;
  clearHoverRevealTimer();
  floatingBubbleHoverRevealTimer = setTimeout(() => {
    floatingBubbleHoverRevealTimer = null;
    if (!floatingBubbleHoverMode() || !state.floatingBubble.collapsed || floatingBubbleDrag) return;
    window.tokenMonitor.peekFloatingBubble?.();
  }, HOVER_REVEAL_DELAY_MS);
}

function handleFloatingBubbleHoverLeave() {
  clearHoverRevealTimer();
  suppressHoverRevealUntilReentry = false;
}

function handleDocumentHoverLeave() {
  if (!floatingBubbleHoverMode() || state.floatingBubble.collapsed) return;
  clearHoverCollapseTimer();
  floatingBubbleHoverCollapseTimer = setTimeout(() => {
    floatingBubbleHoverCollapseTimer = null;
    if (!floatingBubbleHoverMode() || state.floatingBubble.collapsed) return;
    window.tokenMonitor.collapseFloatingBubbleIfIdle?.();
  }, HOVER_COLLAPSE_GRACE_MS);
}

let floatingBubbleDrag = null;
let pendingBubbleDrop = null;

function floatingBubblePointerOffset(event) {
  const rect = els.floatingBubbleTab?.getBoundingClientRect?.();
  const width = rect?.width || els.floatingBubbleTab?.offsetWidth || 18;
  const height = rect?.height || els.floatingBubbleTab?.offsetHeight || 34;
  const rawX = rect ? event.clientX - rect.left : width / 2;
  const rawY = rect ? event.clientY - rect.top : height / 2;
  const offsetX = Number.isFinite(rawX) ? Math.max(0, Math.min(width, rawX)) : width / 2;
  const offsetY = Number.isFinite(rawY) ? Math.max(0, Math.min(height, rawY)) : height / 2;
  return {
    offsetX: Math.round(offsetX),
    offsetY: Math.round(offsetY),
    offsetRatioX: width > 0 ? offsetX / width : 0.5,
    offsetRatioY: height > 0 ? offsetY / height : 0.5
  };
}

function finishFloatingBubbleDrag(pointerId) {
  if (!floatingBubbleDrag || floatingBubbleDrag.pointerId !== pointerId) return null;
  const drag = floatingBubbleDrag;
  floatingBubbleDrag = null;
  els.floatingBubbleTab?.classList.remove('dragging');
  try { els.floatingBubbleTab?.releasePointerCapture?.(pointerId); } catch (_) {}
  return drag;
}

function handleFloatingBubblePointerDown(event) {
  if (!state.floatingBubble.collapsed || event.button !== 0) return;
  pendingBubbleDrop = null;
  clearHoverRevealTimer();
  floatingBubbleDrag = {
    pointerId: event.pointerId,
    startX: event.screenX,
    startY: event.screenY,
    offset: floatingBubblePointerOffset(event),
    moved: false
  };
  els.floatingBubbleTab?.setPointerCapture?.(event.pointerId);
  event.preventDefault();
}

function handleFloatingBubblePointerMove(event) {
  const drag = floatingBubbleDrag;
  if (!drag || drag.pointerId !== event.pointerId) return;
  if (drag.native) return;
  const totalDx = event.screenX - drag.startX;
  const totalDy = event.screenY - drag.startY;
  if (!drag.moved && Math.hypot(totalDx, totalDy) < 4) return;
  const firstMove = !drag.moved;
  drag.moved = true;
  els.floatingBubbleTab?.classList.add('dragging');
  event.preventDefault();
  if (firstMove && event.pointerType === 'mouse' && state.appInfo?.platform === 'win32') {
    drag.native = true;
    window.tokenMonitor.dragWindowsBubble(drag.offset).catch(() => false).then(handled => {
      if (pendingBubbleDrop === drag) {
        pendingBubbleDrop = null;
        if (!handled) moveBubbleToCursor(drag);
        return;
      }
      if (floatingBubbleDrag !== drag) return;
      drag.native = false;
      if (handled) {
        finishFloatingBubbleDrag(drag.pointerId);
        suppressHoverRevealUntilReentry = true;
      } else {
        moveBubbleToCursor(drag);
      }
    });
    return;
  }
  moveBubbleToCursor(drag);
}

function moveBubbleToCursor(drag) {
  const move = window.tokenMonitor.moveFloatingBubble?.(drag.offset);
  move?.catch?.(() => {});
}

function handleFloatingBubblePointerUp(event) {
  const drag = finishFloatingBubbleDrag(event.pointerId);
  if (!drag) return;
  if (!drag.moved) window.tokenMonitor.expandFloatingBubble?.();
  else {
    suppressHoverRevealUntilReentry = true;
    if (drag.native) {
      // The button may already be up when main checks it. Save the release
      // point now, before the cursor can move away during the IPC round trip.
      drag.offset = { ...drag.offset, dropX: event.screenX, dropY: event.screenY };
      pendingBubbleDrop = drag;
    } else {
      moveBubbleToCursor(drag);
    }
  }
  event.preventDefault();
}

function appearancePatchFromControls() {
  const systemGlass = els.systemGlassInputs?.find((input) => input.checked)?.value !== 'off';
  return {
    systemGlass,
    macBackdrop: macBackdropApi.normalizeMacBackdropMode(els.macBackdropInput?.value),
    reduceMotion: els.reduceMotionInputs?.find((input) => input.checked)?.value || 'system',
    tokenNumberAnimation: tokenNumberAnimationApi.normalize(els.tokenNumberAnimationInput?.value),
    showLiveDot: Boolean(els.liveDotInput.checked),
    showToolIcons: Boolean(els.toolIconsInput.checked),
    titleIconOnly: Boolean(els.titleIconInput.checked),
    showCompactTotalTokens: Boolean(els.showCompactTotalTokensInput.checked),
    showLiveTokenRate: Boolean(els.showLiveTokenRateInput.checked),
    liveTokenRateScope: els.liveTokenRateScopeInput?.value === 'device' ? 'device' : 'all',
    compactTokenUnits: els.compactTokenUnitsInput?.value === 'localized' ? 'localized' : 'western',
    settingsInTitlebar: Boolean(els.swapSettingsRefreshInput.checked),
    glassOpacity: Number(els.glassInput.value === '' ? defaultAppearance.glassOpacity : els.glassInput.value),
    glassBlur: Number(els.blurInput.value === '' ? defaultAppearance.glassBlur : els.blurInput.value),
    ...Object.fromEntries(nativeGlassTintSettings.map(([key, mode]) => [key,
      macBackdropApi.normalizeLiquidGlassTint(els[`${key}Input`]?.value, mode)
    ])),
    backgroundImageOpacity: Number(els.backgroundImageOpacityInput?.value || defaultAppearance.backgroundImageOpacity),
    zoomFactor: Number(els.zoomInput.value === '' ? defaultAppearance.zoomFactor * 100 : els.zoomInput.value) / 100
  };
}

function fontControlsFor(role) {
  return role === 'display'
    ? { preset: els.displayFontPreset, input: els.displayFontInput, customRow: els.displayFontCustomRow }
    : { preset: els.interfaceFontPreset, input: els.interfaceFontInput, customRow: els.interfaceFontCustomRow };
}

function syncFontCustomRow(role) {
  const controls = fontControlsFor(role);
  const isCustom = controls.preset?.value === 'custom';
  controls.customRow?.classList.toggle('hidden', !isCustom);
  if (controls.input) controls.input.disabled = !isCustom;
  updateFontPreview(role);
}

function fontFamilyFromControls(role) {
  const controls = fontControlsFor(role);
  return fontSettingsApi.fontFamilyForPreset(controls.preset?.value || (role === 'display' ? 'follow' : 'app'), controls.input?.value, role);
}

function fontPreviewForControls(role) {
  const resolved = resolveMainWindowFonts({
    interfaceFontFamily: fontFamilyFromControls('interface'),
    displayFontFamily: fontFamilyFromControls('display')
  });
  return role === 'display' ? resolved.displayFont : resolved.interfaceFont;
}

function updateFontPreview(role) {
  const preview = role === 'display' ? els.displayFontPreview : els.interfaceFontPreview;
  if (preview) preview.style.fontFamily = fontPreviewForControls(role);
}

function fontPatchFromControls() {
  return {
    interfaceFontFamily: fontFamilyFromControls('interface'),
    displayFontFamily: fontFamilyFromControls('display')
  };
}

function previewFontSettings() {
  syncFontCustomRow('interface');
  syncFontCustomRow('display');
  applyFontSettings(fontPatchFromControls());
}

async function saveFontSettingsFromControls() {
  previewFontSettings();
  await saveSettings(fontPatchFromControls());
}

function handleFontPresetChange(role) {
  syncFontCustomRow(role);
  const controls = fontControlsFor(role);
  previewFontSettings();
  if (controls.preset?.value === 'custom') {
    controls.input?.focus();
    if (!fontSettingsApi.normalizeFontFamily(controls.input?.value)) return;
  }
  void saveFontSettingsFromControls();
}

async function resetInterfaceFont() {
  if (els.interfaceFontPreset) els.interfaceFontPreset.value = 'app';
  if (els.interfaceFontInput) els.interfaceFontInput.value = '';
  syncFontCustomRow('interface');
  previewFontSettings();
  await saveSettings({ interfaceFontFamily: '' });
}

async function resetDisplayFont() {
  if (els.displayFontPreset) els.displayFontPreset.value = 'app';
  if (els.displayFontInput) els.displayFontInput.value = '';
  syncFontCustomRow('display');
  previewFontSettings();
  await saveSettings({ displayFontFamily: fontSettingsApi.DEFAULT_DISPLAY_FONT });
}

function syncFontSettingsControls() {
  if (els.textSizeInput) els.textSizeInput.value = fontSettingsApi.normalizeTextSize(state.settings?.textSize);
  for (const [role, settingKey] of [['interface', 'interfaceFontFamily'], ['display', 'displayFontFamily']]) {
    const controls = fontControlsFor(role);
    const value = fontSettingsApi.normalizeFontFamily(state.settings?.[settingKey]);
    const preset = fontSettingsApi.presetForFontFamily(value, role);
    if (controls.preset) controls.preset.value = preset;
    if (controls.input) controls.input.value = preset === 'custom' ? value : '';
    syncFontCustomRow(role);
    const isInterface = role === 'interface';
    const reset = isInterface ? els.resetInterfaceFontButton : els.resetDisplayFontButton;
    const control = controls.preset?.parentElement.querySelector('.select-control-trigger') || controls.preset;
    syncSettingResetVisibility(reset, control, value === (isInterface ? '' : fontSettingsApi.DEFAULT_DISPLAY_FONT));
  }
}

function syncSliderRow(input) {
  if (!input) return;
  const valueEl = input.closest('.settings-slider-item')?.querySelector('.slider-value');
  if (valueEl) valueEl.textContent = String(Math.round(Number(input.value)));
}

function syncSliderRows() {
  const sliders = [
    [els.glassInput, els.resetGlassButton, defaultAppearance.glassOpacity],
    [els.blurInput, els.resetDepthButton, defaultAppearance.glassBlur],
    [els.backgroundImageOpacityInput, els.resetBackgroundImageOpacityButton, defaultAppearance.backgroundImageOpacity],
    [els.zoomInput, els.resetZoomButton, Math.round(defaultAppearance.zoomFactor * 100)],
    ...nativeGlassTintSettings.map(([key, mode]) => [
      els[`${key}Input`], els[`${key}Reset`], macBackdropApi.normalizeLiquidGlassTint(undefined, mode)
    ])
  ];
  for (const [input, reset, defaultValue] of sliders) {
    syncSliderRow(input);
    if (input) syncSettingResetVisibility(reset, input, Number(input.value) === defaultValue);
  }
}

function applyAppearanceFromControls() {
  const patch = appearancePatchFromControls();
  appearancePreview = { ...appearancePreview, ...patch };
  const { windowsBackdrop } = Object.assign({}, state.settings, ...pendingSettingsPatches);
  applyAppearanceSettings({ windowsBackdrop, ...patch });
  syncSliderRows();
  window.tokenMonitor.previewAppearance?.(appearancePreview).catch(() => {});
}

async function saveAppearanceFromControls() {
  await saveSettings({ ...appearancePatchFromControls(), discordRpcEnabled: Boolean(els.discordRpcInput.checked) });
}

function syncHubModeUi() {
  syncContentForm?.syncSettings();
  const mode = state.settings.hubMode || 'local';
  els.hubModeOptions.value = mode;
  const icloudSupported = state.appInfo?.platform === 'darwin';
  if (els.icloudModeOption) els.icloudModeOption.disabled = !icloudSupported;
  els.hubClientFields.classList.toggle('hidden', mode !== 'client');
  els.hubClientFields.inert = mode !== 'client';
  els.hubHostFields.classList.toggle('hidden', mode !== 'host');
  els.hubHostFields.inert = mode !== 'host';
  if (els.icloudFields) {
    els.icloudFields.classList.toggle('hidden', mode !== 'icloud');
    els.icloudFields.inert = mode !== 'icloud';
  }
  // Blocks outside the per-mode field groups name the modes they belong to.
  for (const node of els.syncMap.querySelectorAll('[data-sync-modes]')) {
    const shown = node.dataset.syncModes.split(' ').includes(mode);
    node.hidden = !shown;
    node.inert = !shown;
  }
  if (mode === 'host') {
    els.hubSecretInput.value = state.settings.hubHostSecret || '';
    renderHubStatus();
  } else {
    renderIcloudStatus();
  }
  syncModeSelect?.sync();
  renderSyncPanel();
  renderHubBuildStatus();
  syncHubConnectionUi();
  syncHubSaveButton();
}

function renderIcloudStatus() {
  if (!els.icloudStatus || !els.icloudRootStatus) return;
  const supported = state.appInfo?.platform === 'darwin';
  const info = state.icloudStatus || state.hubInfo?.icloud || null;
  if (!supported) {
    els.icloudStatus.textContent = t('settings.sync.icloudUnsupported');
    els.icloudStatus.className = 'hub-status';
    els.icloudRootStatus.textContent = '';
    return;
  }
  const status = String(info?.state || 'waiting');
  const labels = {
    available: 'settings.sync.icloudAvailable',
    initializing: 'settings.sync.icloudInitializing',
    starting: 'settings.sync.icloudInitializing',
    waiting: 'settings.sync.icloudWaiting',
    unavailable: 'settings.sync.icloudUnavailable',
    error: 'settings.sync.icloudError',
    stopped: 'settings.sync.icloudWaiting'
  };
  els.icloudStatus.textContent = t(labels[status] || 'settings.sync.icloudWaiting');
  els.icloudStatus.className = `hub-status${status === 'available' ? ' ok' : status === 'error' ? ' error' : ''}`;
  const root = String(info?.root || '').trim();
  els.icloudRootStatus.textContent = root
    ? `${t('settings.sync.icloudRoot')}: ${root}`
    : t('settings.sync.icloudRootWaiting');
}

function renderHubStatus() {
  renderIcloudStatus();
  if (!els.hubStatusRow || !els.hubAddressList) return;
  const info = state.hubInfo;
  const port = Number(state.settings.hubHostPort || 17321);
  const httpsOrigin = String(state.settings.hubHostHttpsUrl || info?.httpsUrl || '');
  const hasHttps = Boolean(httpsOrigin);
  if (els.hubLegacyHostNote) els.hubLegacyHostNote.hidden = hasHttps;
  if (els.hubHttpsSummary) {
    els.hubHttpsSummary.textContent = t(hasHttps ? 'settings.sync.httpsProxyEnabled' : 'settings.sync.httpsProxyOptional');
  }
  if (els.hubHttpsSection) {
    els.hubHttpsSection.dataset.active = String(hasHttps);
    if ((els.hubHttpsSection.dataset.syncedHttps || '') !== httpsOrigin) {
      els.hubHttpsSection.dataset.syncedHttps = httpsOrigin;
      if (hasHttps && els.hubHttpsBody) {
        els.hubHttpsBody.hidden = false;
        els.hubHttpsToggle?.setAttribute('aria-expanded', 'true');
      }
    }
  }
  const awaitingHost = info?.listening && !info.error
    && (state.settings.hubHostHttpsUrl || '') !== (info.httpsUrl || '');
  if (!info || awaitingHost) {
    els.hubStatusRow.textContent = t('settings.sync.starting');
    els.hubStatusRow.className = 'hub-status';
    els.hubAddressList.replaceChildren();
    return;
  }
  if (info.error) {
    const code = info.error.code === 'EADDRINUSE' ? t('settings.sync.portInUse', { port }) : info.error.code || t('settings.common.error');
    els.hubStatusRow.textContent = `${code} — ${info.error.message}`;
    els.hubStatusRow.className = 'hub-status error';
    els.hubAddressList.replaceChildren();
    return;
  }
  if (!info.listening) {
    els.hubStatusRow.textContent = t('settings.sync.hubStopped');
    els.hubStatusRow.className = 'hub-status';
    els.hubAddressList.replaceChildren();
    return;
  }
  els.hubStatusRow.textContent = t(info.httpsUrl ? 'settings.sync.listeningLoopback' : 'settings.sync.listening', { port: info.listeningPort });
  els.hubStatusRow.className = 'hub-status ok';
  renderHubAddresses(info.lanAddresses || [], info.listeningPort, info.httpsUrl);
}

const SYNC_PANEL_AGE_REFRESH_MS = 30_000;
const SYNC_UPLOAD_INTERVAL_KEYS = {
  600000: 'settings.sync.uploadInterval.10m',
  1200000: 'settings.sync.uploadInterval.20m',
  1800000: 'settings.sync.uploadInterval.30m'
};
let syncPanelRows = [];
let syncPanelListScope = '';
let syncPanelAgeTimer = 0;
const syncPanelSignalObserver = els.syncPanelSignal && typeof IntersectionObserver === 'function'
  ? new IntersectionObserver(([entry]) => {
    els.syncPanelSignal.dataset.visible = String(entry.isIntersecting);
  }, { root: els.settingsPanel }) : null;
syncPanelSignalObserver?.observe(els.syncPanelSignal);
window.addEventListener('pagehide', () => syncPanelSignalObserver?.disconnect(), { once: true });

// The sync settings status and device list reflect what the sync backend holds. Runs on every connection/stats push while the
// settings panel is open; keyed rows keep their controls through updates and sorting.
function renderSyncPanel() {
  if (!els.syncDevicePanel) return;
  const hubMode = state.settings?.hubMode || 'local';
  const shared = SHARED_SYNC_MODES.has(hubMode)
    && (hubMode !== 'icloud' || state.appInfo?.platform === 'darwin');
  if (els.deviceIconLocalRow) els.deviceIconLocalRow.hidden = shared && state.mode === 'sync'
    && state.stats?.devices?.some(device => device.deviceId === state.settings?.deviceId);
  els.syncDevicePanel.hidden = !shared;
  if (!shared) {
    syncPanelRows = [];
    renderSyncPanelDevices(syncPanelRows);
    stopSyncPanelAgeTimer();
    return;
  }
  // Client mode without a Hub URL runs the local collector, whose stats hold
  // only this machine: that is not a device list from any Hub.
  syncPanelRows = state.mode === 'sync'
    ? syncDevicePanelApi.deviceRows(state.stats?.devices, {
      localDeviceId: state.settings?.deviceId || ''
    })
    : [];
  renderSyncPanelConnection(hubMode);
  renderSyncPanelDevices(syncPanelRows);
  updateSyncPanelAges();
  if (!syncPanelAgeTimer) syncPanelAgeTimer = setInterval(tickSyncPanelAges, SYNC_PANEL_AGE_REFRESH_MS);
}

function renderSyncPanelConnection(hubMode) {
  els.syncPanelSignal.dataset.windowHidden = String(isRendererWindowHidden());
  const show = hubMode === 'client';
  els.syncPanelConnection.hidden = !show;
  if (!show) return;
  const failure = streamFailureText(state.streamFailure);
  const connection = syncDevicePanelApi.clientConnectionState({
    mode: state.mode,
    streamConnected: state.streamConnected,
    failureReason: failure
  });
  els.syncPanelConnection.dataset.state = connection;
  els.syncPanelState.textContent = t(`settings.sync.panel.${connection}`);
  els.syncPanelDetail.textContent = connection === 'disconnected' ? failure : '';
  els.syncPanelDetail.hidden = connection !== 'disconnected';
  if (els.syncPanelUpload) els.syncPanelUpload.hidden = !String(state.settings?.hubUrl || '').trim();
}

function syncPanelUploadText() {
  const local = syncPanelRows.find((row) => row.isLocal);
  if (!local) return '';
  const age = relativeAgeLabel(local.syncedAt);
  const uploaded = age ? t('settings.sync.panel.lastUpload', { age }) : t('settings.sync.panel.notUploaded');
  const intervalKey = SYNC_UPLOAD_INTERVAL_KEYS[Number(state.settings?.syncUploadIntervalMs) || 0];
  return intervalKey ? `${uploaded} · ${t(intervalKey)}` : uploaded;
}

function syncPanelPresenceText(row) {
  const age = relativeAgeLabel(row.syncedAt);
  if (row.isLocal && !row.syncedAt) return t('settings.sync.panel.notUploaded');
  if (row.stale) return age ? `${t('home.staleDevice')} · ${deviceSyncedLabel(row.syncedAt)}` : t('home.staleDevice');
  return deviceSyncedLabel(row.syncedAt);
}

function updateSyncPanelAges() {
  if (els.syncPanelUpload && !els.syncPanelUpload.hidden) {
    els.syncPanelUpload.textContent = syncPanelUploadText() || t('settings.sync.panel.notUploaded');
  }
  const rowsByKey = new Map(syncPanelRows.map((row) => [row.key, row]));
  for (const element of els.syncDeviceList?.querySelectorAll('.sync-device-age') || []) {
    const row = rowsByKey.get(element.dataset.key);
    if (!row) continue;
    element.textContent = syncPanelPresenceText(row);
    const date = row.syncedAt ? new Date(row.syncedAt) : null;
    element.setAttribute('aria-description', date && !Number.isNaN(date.getTime()) ? date.toLocaleString(currentLocale()) : '');
  }
}

function tickSyncPanelAges() {
  if (!isSettingsSurfaceVisible() || els.syncDevicePanel?.hidden) {
    stopSyncPanelAgeTimer();
    return;
  }
  updateSyncPanelAges();
}

function stopSyncPanelAgeTimer() {
  if (!syncPanelAgeTimer) return;
  clearInterval(syncPanelAgeTimer);
  syncPanelAgeTimer = 0;
}

function renderSyncPanelDevices(rows) {
  const counts = syncDevicePanelApi.deviceCounts(rows);
  els.syncPanelCount.textContent = counts.total > 0 ? t('settings.sync.panel.onlineCount', counts) : '';
  const list = els.syncDeviceList;
  const scope = JSON.stringify([
    state.settings?.hubMode, state.mode, state.settings?.deviceId,
    state.settings?.hubUrl, state.settings?.secret,
    state.settings?.hubHostPort, state.settings?.hubHostSecret
  ]);
  if (scope !== syncPanelListScope) {
    for (const select of list.querySelectorAll('.device-icon-select')) deviceIconsApi.destroyDeviceIconSelect(select);
    for (const remove of list.querySelectorAll('.device-delete-button')) resetDeviceDeleteConfirmation(remove);
    list.replaceChildren();
    syncPanelListScope = scope;
  }
  const existing = new Map(Array.from(list.children, item => [item.dataset.key, item]));
  const wanted = new Set(rows.map(row => row.key));
  for (const [key, item] of existing) {
    if (wanted.has(key)) continue;
    const select = item.querySelector('.device-icon-select');
    if (select) deviceIconsApi.destroyDeviceIconSelect(select);
    const remove = item.querySelector('.device-delete-button');
    if (remove) resetDeviceDeleteConfirmation(remove);
    item.remove();
  }
  if (rows.length === 0) {
    const empty = document.createElement('div');
    empty.className = 'sync-device-empty';
    empty.textContent = t(state.mode === 'sync' ? 'settings.sync.panel.empty' : 'settings.sync.panel.waiting');
    list.replaceChildren(empty);
    return;
  }
  rows.forEach((row, index) => {
    let item = existing.get(row.key);
    if (item) updateSyncDeviceRow(item, row);
    else item = syncDeviceRow(row);
    const before = list.children[index] || null;
    if (before === item) return;
    // Moving a live row with insertBefore would blur its confirmation button.
    if (item.parentElement === list) list.moveBefore(item, before);
    else list.insertBefore(item, before);
  });
}

function syncDeviceRow(row) {
  const item = document.createElement('div');
  item.className = `sync-device-row${row.isLocal ? ' is-local' : ''}${row.stale ? ' is-stale' : ''}`;
  item.dataset.key = row.key;

  const mark = document.createElement('span');
  mark.className = 'sync-device-mark';
  mark.setAttribute('aria-hidden', 'true');

  const main = document.createElement('div');
  main.className = 'sync-device-main';
  const title = document.createElement('div');
  title.className = 'sync-device-title';
  const name = document.createElement('span');
  name.className = 'sync-device-name';
  title.append(name);
  const meta = document.createElement('div');
  meta.className = 'sync-device-meta';
  const metaText = document.createElement('span');
  metaText.className = 'sync-device-meta-text';
  meta.append(metaText);
  main.append(title, meta);

  const side = document.createElement('div');
  side.className = 'sync-device-side';
  const presence = document.createElement('span');
  presence.className = 'sync-device-presence';
  const dot = document.createElement('span');
  dot.className = 'sync-device-dot';
  dot.setAttribute('aria-hidden', 'true');
  const age = document.createElement('span');
  age.className = 'sync-device-age';
  age.dataset.key = row.key;
  presence.append(dot, age);
  side.append(presence);

  item.append(mark, main, side);
  updateSyncDeviceRow(item, row);
  return item;
}

let deviceIconSave = Promise.resolve();
function saveDeviceIcon(deviceId, kind, detectedKind) {
  const scope = state.settings.deviceIconScope || 'local';
  const save = deviceIconSave.then(() => saveSettings(deviceIconsApi.deviceIconPatch(
    { ...state.settings, deviceIconScope: scope }, deviceId, kind, detectedKind
  )));
  deviceIconSave = save.catch(() => {});
  return save;
}

function updateSyncDeviceRow(item, row) {
  const iconKind = deviceIconsApi.deviceIconKind(state.settings, { ...row, deviceId: row.key });
  const signature = JSON.stringify([
    iconKind, row.deviceKind, deviceIconsApi.deviceIconOverride(state.settings, row.key), state.settings?.deviceIconScope,
    currentLocale(), row.name, row.hostname, row.platform, row.osName, row.osVersion,
    row.agentVersion, row.agentRuntime, row.isLocal, row.stale, row.canRemove,
    devicesBeingDeleted.has(row.key), Boolean(window.tokenMonitor.deleteDevice)
  ]);
  if (item.dataset.signature === signature) return;
  item.dataset.signature = signature;
  item.className = `sync-device-row${row.isLocal ? ' is-local' : ''}${row.stale ? ' is-stale' : ''}`;
  const mark = item.querySelector('.sync-device-mark');
  const os = osIconFor(row.platform);
  mark.className = os ? `sync-device-mark row-icon row-icon-os-${os}` : 'sync-device-mark sync-device-mark-generic';
  const name = item.querySelector('.sync-device-name');
  name.textContent = row.name;
  name.setAttribute('aria-label', row.hostname && row.hostname !== row.name ? `${row.name} · ${row.hostname}` : row.name);
  const title = item.querySelector('.sync-device-title');
  let badge = title.querySelector('.sync-device-badge');
  if (row.isLocal) {
    if (!badge) {
      badge = document.createElement('span');
      badge.className = 'sync-device-badge';
      title.append(badge);
    }
    badge.textContent = t('settings.sync.panel.thisDevice');
  } else badge?.remove();
  item.querySelector('.sync-device-meta-text').textContent = [
    deviceBreakdownApi.devicePlatformLabel(row.platform, row.osName, row.osVersion),
    [deviceRuntimeLabel(row.agentRuntime), row.agentVersion ? `v${row.agentVersion}` : ''].filter(Boolean).join(' ')
  ].filter(Boolean).join(' · ');
  const side = item.querySelector('.sync-device-side');
  let iconSelect = item.querySelector('.device-icon-select');
  if (!iconSelect) {
    const control = document.createElement('span');
    control.className = 'sync-device-icon-control';
    iconSelect = document.createElement('select');
    iconSelect.className = 'device-icon-select';
    iconSelect.addEventListener('change', async () => {
      iconSelect.disabled = true;
      deviceIconsApi.syncDeviceIconSelect(iconSelect);
      try { await saveDeviceIcon(row.key, iconSelect.value, iconSelect.dataset.detectedKind); }
      finally {
        iconSelect.disabled = false;
        iconSelect.value = deviceIconsApi.deviceIconKind(state.settings, { deviceId: row.key, deviceKind: iconSelect.dataset.detectedKind });
        deviceIconsApi.syncDeviceIconSelect(iconSelect);
      }
    });
    control.append(iconSelect);
    title.append(control);
  }
  iconSelect.setAttribute('aria-label', `${t('devices.icon.label')} · ${row.name}`);
  deviceIconsApi.populateDeviceIconSelect(iconSelect, t, row.deviceKind);
  iconSelect.value = iconKind;
  deviceIconsApi.syncDeviceIconSelect(iconSelect);
  let remove = side.querySelector('.device-delete-button');
  if (row.canRemove && row.stale && !row.isLocal && window.tokenMonitor.deleteDevice) {
    if (!remove) {
      remove = createDeviceRemoveButton(row.key, t('devices.remove'), t('devices.removeConfirm'));
      const action = document.createElement('span');
      action.className = 'sync-device-action';
      action.append(remove);
      side.append(action);
    }
    remove.dataset.idleText = t('devices.remove');
    remove.dataset.confirmText = t('devices.removeConfirm');
    remove.querySelector('.device-delete-label').textContent = remove.dataset.confirm === 'true'
      ? remove.dataset.confirmText : remove.dataset.idleText;
    remove.disabled = devicesBeingDeleted.has(row.key);
  } else if (remove) {
    resetDeviceDeleteConfirmation(remove);
    remove.parentElement.remove();
  }
}

function renderHubBuildStatus() {
  if (!els.hubBuildStatus) return;
  const savedUrl = String(state.settings?.hubUrl || '').trim().replace(/\/$/, '');
  const visible = state.settings?.hubMode === 'client'
    && (!state.hubBuildStatus?.hubUrl || state.hubBuildStatus.hubUrl === savedUrl);
  const model = visible ? hubBuildPresentationApi.presentation(state.hubBuildStatus) : null;
  // Label the confirmed backend, not its version status. Version notices stay
  // near the connection fields, and a matching build needs no extra message.
  const current = model?.tone === 'ok';
  const knownRuntime = ['cloudflare-worker', 'node-hub'].includes(state.hubBuildStatus?.runtime);
  if (els.syncPanelBuild) {
    els.syncPanelBuild.hidden = !model || !knownRuntime;
    els.syncPanelBuild.textContent = model && knownRuntime ? t(model.targetKey) : '';
  }
  if (!model || current) {
    els.hubBuildStatus.hidden = true;
    els.hubBuildStatus.textContent = '';
    return;
  }
  const target = t(model.targetKey);
  els.hubBuildStatus.textContent = t(model.key, { target });
  els.hubBuildStatus.className = `hub-status hub-build-status${model.tone ? ` ${model.tone}` : ''}`;
  els.hubBuildStatus.hidden = false;
}

let hubAddressesExpanded = false;
function hubAddressRow(url, interfaceName = '') {
  const row = document.createElement('div');
  row.className = 'hub-address-row';
  const code = document.createElement('code');
  code.textContent = url;
  const ifaceLabel = document.createElement('span');
  ifaceLabel.className = 'hub-address-iface';
  ifaceLabel.textContent = interfaceName;
  const copy = document.createElement('button');
  copy.type = 'button';
  copy.className = 'icon-button';
  copy.setAttribute('aria-label', t('settings.sync.copyUrl', { url }));
  copy.textContent = '⧉';
  copy.addEventListener('click', () => copyToClipboard(url, copy));
  row.append(code, ifaceLabel, copy);
  return row;
}

function renderHubAddresses(addresses, port, httpsUrl = '') {
  els.hubAddressList.replaceChildren();
  if (httpsUrl) {
    const header = document.createElement('div');
    header.className = 'hub-address-header';
    header.textContent = t('settings.sync.connectWith');
    els.hubAddressList.append(header, hubAddressRow(httpsUrl));
    return;
  }
  if (addresses.length === 0) {
    const empty = document.createElement('div');
    empty.className = 'hub-address-empty';
    empty.textContent = t('settings.sync.noLanAddress', { port });
    els.hubAddressList.appendChild(empty);
    return;
  }
  // Lead with the network card other devices most likely share, not a VPN or
  // virtual adapter; the rest stay one click away.
  const physical = addr => /^(en|eth|wl|wi-?fi|ethernet)/i.test(String(addr.interface || ''));
  const ordered = [...addresses.filter(physical), ...addresses.filter(addr => !physical(addr))];
  const header = document.createElement('div');
  header.className = 'hub-address-header';
  header.textContent = t('settings.sync.connectWith');
  const lanRow = (addr) => hubAddressRow(`http://${addr.address}:${port}`, addr.interface);
  els.hubAddressList.append(header, lanRow(ordered[0]));
  const rest = ordered.slice(1);
  if (rest.length === 0) return;
  const extra = document.createElement('div');
  extra.className = 'hub-address-extra';
  extra.id = 'hubAddressExtra';
  extra.hidden = !hubAddressesExpanded;
  extra.append(...rest.map(lanRow));
  const more = document.createElement('button');
  more.type = 'button';
  more.className = 'hub-address-more';
  more.setAttribute('aria-expanded', String(hubAddressesExpanded));
  more.setAttribute('aria-controls', extra.id);
  more.textContent = hubAddressesExpanded ? t('settings.sync.fewerAddresses') : t('settings.sync.moreAddresses', { count: rest.length });
  more.addEventListener('click', () => {
    hubAddressesExpanded = !hubAddressesExpanded;
    renderHubAddresses(addresses, port);
    els.hubAddressList.querySelector('.hub-address-more')?.focus({ preventScroll: true });
  });
  // The toggle precedes the rows it reveals, so Tab reaches them next.
  els.hubAddressList.append(more, extra);
}

async function copyToClipboard(text, button) {
  try {
    if (window.tokenMonitor.copyText) await window.tokenMonitor.copyText(text);
    else await navigator.clipboard.writeText(text);
    if (button) {
      const previous = button.textContent;
      button.textContent = '✓';
      setTimeout(() => { button.textContent = previous; }, 900);
    }
    return true;
  } catch (_) {
    return false;
  }
}

async function refreshHubInfo() {
  if (!window.tokenMonitor.getHubInfo) return;
  try {
    state.hubInfo = await window.tokenMonitor.getHubInfo();
    if (state.hubInfo?.icloud) state.icloudStatus = state.hubInfo.icloud;
    renderHubStatus();
  } catch (_) { /* ignore */ }
}

const HUB_BUILD_STATUS_REFRESH_TTL_MS = 5 * 60 * 1000;
let hubBuildStatusRequest = 0;
let hubBuildStatusLastProbeAt = 0;

function hubBuildStatusRefreshDue(now = Date.now()) {
  return !hubBuildStatusLastProbeAt
    || now < hubBuildStatusLastProbeAt
    || now - hubBuildStatusLastProbeAt >= HUB_BUILD_STATUS_REFRESH_TTL_MS;
}

async function refreshHubBuildStatus() {
  const request = ++hubBuildStatusRequest;
  if (!window.tokenMonitor.getHubBuildStatus || state.settings?.hubMode !== 'client') {
    hubBuildStatusLastProbeAt = 0;
    state.hubBuildStatus = null;
    renderHubBuildStatus();
    return;
  }
  hubBuildStatusLastProbeAt = Date.now();
  const requestedUrl = String(state.settings.hubUrl || '').trim().replace(/\/$/, '');
  try {
    const result = await window.tokenMonitor.getHubBuildStatus();
    const currentUrl = String(state.settings.hubUrl || '').trim().replace(/\/$/, '');
    if (request !== hubBuildStatusRequest
      || currentUrl !== requestedUrl
      || (result?.hubUrl && result.hubUrl !== currentUrl)) return;
    state.hubBuildStatus = result;
  } catch (_) {
    const currentUrl = String(state.settings.hubUrl || '').trim().replace(/\/$/, '');
    if (request !== hubBuildStatusRequest || currentUrl !== requestedUrl) return;
    state.hubBuildStatus = null;
  }
  renderHubBuildStatus();
}

const periodTabs = document.getElementById('periodTabs');
const legacyPeriodTabs = Array.from(periodTabs.querySelectorAll('.tab'));
let periodTabSignature = '';
const shownPeriodTabs = document.getElementById('shownPeriodTabs');
const availablePeriodTabs = document.getElementById('availablePeriodTabs');
const resetPeriodTabs = document.getElementById('resetPeriodTabs');
const periodTabsError = document.getElementById('periodTabsError');
let periodOrderSaving = false;

let draggedPeriod = '';
let periodDropMarker = null;

function clearPeriodDropMarker() {
  periodDropMarker?.removeAttribute('data-period-drop');
  periodDropMarker = null;
}

const periodTabDrag = rowDragControllerApi.createRowDragController({
  axis: 'grid',
  dragSort: verticalDragSortApi,
  getList: () => shownPeriodTabs,
  getScrollPanel: () => els.settingsPanel,
  rowSelector: '.period-tab-chip',
  idKey: 'period',
  preserveScroll: preserveSettingsPanelScroll,
  applyOrder: order => placePeriodChips(shownPeriodTabs, order),
  previewOrderAt(x, y) {
    const target = x === undefined ? null : document.elementFromPoint(x, y);
    const canRemove = availablePeriodTabs.contains(target)
      && shownPeriodOrder().length > fixedPeriodRangesApi.MIN_PERIOD_TABS;
    if (canRemove) availablePeriodTabs.dataset.periodDrop = 'list';
    else availablePeriodTabs.removeAttribute('data-period-drop');
    return shownPeriodTabs.contains(target);
  },
  onDropOutside(event, period) {
    const target = document.elementFromPoint(event.clientX, event.clientY);
    if (shownPeriodTabs.contains(target)) return false;
    const order = shownPeriodOrder();
    if (availablePeriodTabs.contains(target) && order.length > fixedPeriodRangesApi.MIN_PERIOD_TABS) {
      void savePeriodTabOrder(order.filter(id => id !== period), period);
    }
    return true;
  },
  mirrorOrder: () => { periodOrderSaving = true; },
  persistOrder: (order, period) => void savePeriodTabOrder(order, period),
  requestRender: syncPeriodTabSettings
});

function periodInsertionTarget(event) {
  const chip = event.target.closest('.period-tab-chip');
  if (!chip) return { chip: shownPeriodTabs, edge: 'list' };
  const rect = chip.getBoundingClientRect();
  return { chip, edge: event.clientX < rect.left + rect.width / 2 ? 'before' : 'after' };
}

shownPeriodTabs.addEventListener('dragover', event => {
  clearPeriodDropMarker();
  if (!draggedPeriod || periodOrderSaving || shownPeriodOrder().length >= fixedPeriodRangesApi.MAX_PERIOD_TABS) return;
  event.preventDefault();
  event.dataTransfer.dropEffect = 'move';
  const { chip, edge } = periodInsertionTarget(event);
  periodDropMarker = chip;
  chip.dataset.periodDrop = edge;
});
shownPeriodTabs.addEventListener('dragleave', event => {
  if (!shownPeriodTabs.contains(event.relatedTarget)) clearPeriodDropMarker();
});
shownPeriodTabs.addEventListener('drop', event => {
  clearPeriodDropMarker();
  const order = [...shownPeriodOrder()];
  if (!draggedPeriod || periodOrderSaving || order.length >= fixedPeriodRangesApi.MAX_PERIOD_TABS) return;
  event.preventDefault();
  const { chip, edge } = periodInsertionTarget(event);
  const index = edge === 'list' ? order.length : order.indexOf(chip.dataset.period) + Number(edge === 'after');
  order.splice(index, 0, draggedPeriod);
  void savePeriodTabOrder(order, draggedPeriod);
});

function shownPeriodOrder() {
  const custom = state.settings?.periodTabOrder;
  if (custom?.length) return custom;
  return ['today', legacyMiddlePeriod(), 'allTime'];
}

function periodLabelKey(period) {
  return period === 'today' || period === 'allTime' ? `trayComposer.period.${period}` : `periodRange.${period}`;
}

function syncPeriodButtonName(button, period, { tooltip = false } = {}) {
  const name = t(periodLabelKey(period));
  if (button.getAttribute('aria-label') === name) return;
  if (tooltip) limitWindowsView.setDetailTooltip(button, [{ full: name }], { centered: true });
  else button.setAttribute('aria-label', name);
}

function placePeriodChips(list, order) {
  order.forEach((period, index) => {
    const chip = periodChips.get(period);
    const before = list.children[index] || null;
    if (chip === before) return;
    // Preserve focus while moving live chips so their tooltips don't reopen.
    if (chip.isConnected) list.moveBefore(chip, before);
    else list.insertBefore(chip, before);
  });
}

async function savePeriodTabOrder(order, focusPeriod) {
  periodOrderSaving = true;
  shownPeriodTabs.setAttribute('aria-busy', 'true');
  periodTabsError.classList.add('hidden');
  try {
    await saveSettings({ periodTabOrder: order });
  } catch (_) {
    periodTabsError.textContent = t('periodRange.tabsSaveFailed');
    periodTabsError.classList.remove('hidden');
  } finally {
    periodOrderSaving = false;
    shownPeriodTabs.removeAttribute('aria-busy');
    const restoreFocus = document.activeElement === resetPeriodTabs;
    preserveSettingsPanelScroll(syncPeriodTabSettings);
    if (restoreFocus && resetPeriodTabs.hidden) periodChips.get(focusPeriod)?.focus({ preventScroll: true });
  }
}

const periodChips = new Map(fixedPeriodRangesApi.PERIOD_TAB_OPTIONS.map(period => {
  const chip = document.createElement('button');
  chip.type = 'button';
  chip.className = 'tab period-tab-chip';
  chip.dataset.period = period;
  chip.append(document.createElement('span'));
  const dismissTooltip = () => chip.querySelector('.limit-detail-tooltip:popover-open')?.hidePopover();
  chip.addEventListener('pointerdown', event => {
    if (!periodOrderSaving && chip.parentElement === shownPeriodTabs) {
      dismissTooltip();
      periodTabDrag.startRowDrag(event, period);
    }
  });
  chip.addEventListener('dragstart', event => {
    if (periodOrderSaving || chip.parentElement !== availablePeriodTabs || chip.getAttribute('aria-disabled') === 'true') {
      event.preventDefault();
      return;
    }
    draggedPeriod = period;
    event.dataTransfer.effectAllowed = 'move';
    event.dataTransfer.setData('text/plain', period);
    dismissTooltip();
    chip.classList.add('dragging');
  });
  chip.addEventListener('dragend', () => {
    chip.classList.remove('dragging');
    draggedPeriod = '';
    clearPeriodDropMarker();
    syncPeriodTabSettings();
  });
  chip.addEventListener('click', () => {
    if (periodOrderSaving || draggedPeriod || periodTabDrag.isDragging() || chip.getAttribute('aria-disabled') === 'true') return;
    dismissTooltip();
    const order = shownPeriodOrder();
    const next = order.includes(period) ? order.filter(id => id !== period) : [...order, period];
    void savePeriodTabOrder(next, period);
  });
  chip.addEventListener('keydown', event => {
    if (!event.altKey || periodOrderSaving || draggedPeriod || periodTabDrag.isDragging() || chip.parentElement !== shownPeriodTabs) return;
    const offset = event.key === 'ArrowLeft' ? -1 : event.key === 'ArrowRight' ? 1 : 0;
    if (!offset) return;
    event.preventDefault();
    const order = [...shownPeriodOrder()];
    const index = order.indexOf(period);
    const target = index + offset;
    if (target < 0 || target >= order.length) return;
    order.splice(target, 0, ...order.splice(index, 1));
    dismissTooltip();
    void savePeriodTabOrder(order, period);
  });
  return [period, chip];
}));

function syncPeriodTabSettings() {
  if (periodOrderSaving || draggedPeriod || periodTabDrag.deferRender()) return;
  const order = shownPeriodOrder();
  const available = fixedPeriodRangesApi.PERIOD_TAB_OPTIONS.filter(period => !order.includes(period));
  placePeriodChips(shownPeriodTabs, order);
  placePeriodChips(availablePeriodTabs, available);
  resetPeriodTabs.hidden = !state.settings.periodTabOrder?.length;
  for (const [period, chip] of periodChips) {
    const shown = order.includes(period);
    const countLimit = shown ? fixedPeriodRangesApi.MIN_PERIOD_TABS : fixedPeriodRangesApi.MAX_PERIOD_TABS;
    chip.firstElementChild.textContent = fixedPeriodRangesApi.displayLabel(period);
    syncPeriodButtonName(chip, period, { tooltip: true });
    chip.draggable = !shown;
    chip.setAttribute('aria-pressed', String(shown));
    chip.setAttribute('aria-disabled', String(order.length === countLimit));
    if (shown) chip.setAttribute('aria-keyshortcuts', 'Alt+ArrowLeft Alt+ArrowRight');
    else chip.removeAttribute('aria-keyshortcuts');
  }
}

resetPeriodTabs.addEventListener('click', () => {
  if (!periodOrderSaving && !draggedPeriod && !periodTabDrag.isDragging()) void savePeriodTabOrder([], 'today');
});

function ensureVisiblePeriod(order) {
  if (!order.includes(state.period)) setPeriod(order[0]);
}

function syncPeriodTabs() {
  const order = state.settings?.periodTabOrder || [];
  const custom = order.length > 0;
  const signature = order.join(',');
  if (signature !== periodTabSignature) {
    if (state.periodMenuOpen) setPeriodMenuOpen(false);
    periodTabSignature = signature;
    const buttons = custom ? order.map(period => {
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'tab';
      button.dataset.period = period;
      button.textContent = fixedPeriodRangesApi.displayLabel(period);
      return button;
    }) : legacyPeriodTabs;
    for (const tab of periodTabs.querySelectorAll('.tab')) tab.remove();
    periodTabs.append(...buttons);
    periodTabs.style.setProperty('--period-count', String(buttons.length));
    periodTabs.parentElement.style.setProperty('--period-width', `${Math.max(148, buttons.length * 44)}px`);
    periodTabs.classList.toggle('custom-period-tabs', custom);
  }
  const tabs = Array.from(periodTabs.querySelectorAll('.tab'));
  const activeSlot = custom ? state.period : fixedPeriodRangesApi.slotForSelection(state.period);
  const activeIndex = Math.max(0, tabs.findIndex(tab => (tab.dataset.periodSlot || tab.dataset.period) === activeSlot));
  periodTabs.style.setProperty('--period-index', String(activeIndex));
  if (!custom) {
    const mode = legacyMiddlePeriod();
    els.monthPeriodTab.textContent = fixedPeriodRangesApi.displayLabel(mode);
    els.monthPeriodTab.dataset.period = mode;
    syncPeriodMenu();
  }
  for (const tab of tabs) {
    const active = (tab.dataset.periodSlot || tab.dataset.period) === activeSlot;
    tab.classList.toggle('active', active);
    tab.setAttribute('aria-pressed', String(active));
    syncPeriodButtonName(tab, tab.dataset.period);
  }
}

const HUB_DRAFT_FIELDS = [
  ['hubUrl', 'hubUrlInput'],
  ['secret', 'secretInput'],
  ['deviceId', 'deviceIdInput'],
  ['hubHostPort', 'hubPortInput'],
  ['hubHostHttpsUrl', 'hubHttpsUrlInput']
];
const hubDraftDirty = Object.fromEntries(HUB_DRAFT_FIELDS.map(([field]) => [field, false]));
const hubDraftRevisions = Object.fromEntries(HUB_DRAFT_FIELDS.map(([field]) => [field, 0]));
let hubSaveBusy = false;
let hubSaveInFlightRevisions = null;
const CLIENT_CONNECTION_FIELDS = ['hubUrl', 'secret', 'deviceId'];
let clientConnectionEditing = false;
let clientConnectionEditRevision = 0;
let hubSaveError = false;
let hubProfileAdding = false;
let hubProfileNameDraft = null;

function clientConnectionHasDraft() {
  return hubProfileAdding || hubProfileNameDraft !== null || CLIENT_CONNECTION_FIELDS.some(field => hubDraftDirty[field]);
}

function syncHubConnectionUi() {
  if (!els.syncConnectionEditor) return;
  const client = state.settings?.hubMode === 'client';
  const configured = Boolean(String(state.settings?.hubUrl || '').trim());
  const editing = clientConnectionEditing || clientConnectionHasDraft() || !configured;
  const focusedEditor = els.syncConnectionEditor.contains(document.activeElement)
    || els.syncDeviceSettings.contains(document.activeElement);
  els.syncConnectionEdit.hidden = !client || editing;
  els.syncConnectionEdit.disabled = hubSaveBusy;
  if (client && !editing && focusedEditor && isSettingsSurfaceVisible()) {
    els.syncConnectionEdit.focus({ preventScroll: true });
  }
  els.syncConnectionEditor.hidden = !client || !editing;
  els.syncConnectionEditor.inert = !client || !editing;
  els.syncDeviceSettings.hidden = client && !editing;
  els.syncDeviceSettings.inert = client && !editing;
  els.syncConnectionCancel.hidden = !client || !editing;
  els.syncConnectionCancel.disabled = hubSaveBusy;
  els.syncConnectionIdentity.hidden = !client || editing;
  setHoverMarqueeText(els.syncConnectionEndpoint, syncDevicePanelApi.connectionEndpoint(state.settings?.hubUrl)
    || t('settings.sync.savedEndpoint'));
  els.syncUploadIntervalRow.hidden = !client;
  els.syncUploadIntervalRow.inert = !client;
  els.syncConnectionSaveError.hidden = !hubSaveError;
  els.syncConnectionSaveError.textContent = hubSaveError ? t('settings.sync.saveFailed') : '';
  syncHubProfileControls();
}

const HUB_PROFILE_ADD_VALUE = '__add__';

function syncHubProfileControls() {
  if (!els.hubProfileSelect) return;
  const profiles = state.settings?.hubProfiles || [];
  const activeId = state.settings?.activeHubProfileId || '';
  const key = JSON.stringify([profiles, currentLanguage()]);
  if (els.hubProfileSelect.dataset.profiles !== key) {
    els.hubProfileSelect.replaceChildren();
    for (const profile of profiles) {
      const option = document.createElement('option');
      option.value = profile.id;
      option.textContent = profile.name || profile.endpoint;
      if (profile.name && profile.name !== profile.endpoint) option.dataset.tmSelectDescription = profile.endpoint;
      els.hubProfileSelect.append(option);
    }
    const add = document.createElement('option');
    add.value = HUB_PROFILE_ADD_VALUE;
    add.textContent = `${t('settings.sync.addHub')}…`;
    els.hubProfileSelect.append(add);
    els.hubProfileSelect.dataset.profiles = key;
  }
  els.hubProfileSelect.value = activeId;
  const editing = clientConnectionEditing || clientConnectionHasDraft();
  // The picker replaces the read-only status card's job of naming the Hub, so it
  // stays out of the way while a connection is being edited or first entered.
  els.hubProfilePicker.hidden = !profiles.length || editing;
  // The picker already names the connection, so the status card then reports
  // only its state instead of repeating the endpoint.
  els.syncConnectionEndpoint.hidden = !els.hubProfilePicker.hidden;
  els.hubProfileSelect.disabled = hubSaveBusy;
  // Removing lives in the editor of an existing profile; the last profile is
  // left to the sync-mode selector so the client is never left without a Hub.
  els.hubProfileRemove.hidden = !editing || hubProfileAdding || profiles.length < 2 || !activeId;
  els.hubProfileRemove.disabled = hubSaveBusy;
  els.hubProfileNameInput.disabled = hubSaveBusy;
  if (hubProfileNameDraft === null) {
    els.hubProfileNameInput.value = profiles.find(profile => profile.id === activeId)?.name || '';
  }
}

function beginClientConnectionEdit({ focus = false } = {}) {
  if (state.settings?.hubMode !== 'client' || clientConnectionEditing) return;
  if (focus) syncHubDraftFields();
  clientConnectionEditing = true;
  clientConnectionEditRevision += 1;
  hubSaveError = false;
  preserveSettingsPanelScroll(() => {
    syncHubConnectionUi();
    if (focus) els.hubUrlInput.focus({ preventScroll: true });
  });
}

function cancelClientConnectionEdit() {
  if (hubSaveBusy || state.settings?.hubMode !== 'client') return;
  hubProfileAdding = false;
  hubProfileNameDraft = null;
  clientConnectionEditing = false;
  clientConnectionEditRevision += 1;
  hubSaveError = false;
  for (const [field, inputId] of HUB_DRAFT_FIELDS) {
    if (!CLIENT_CONNECTION_FIELDS.includes(field)) continue;
    hubDraftDirty[field] = false;
    els[inputId].value = state.settings?.[field] || '';
  }
  preserveSettingsPanelScroll(() => {
    syncHubDraftFields();
    if (!String(state.settings?.hubUrl || '').trim()) els.hubUrlInput.focus({ preventScroll: true });
  });
}

function finishClientConnectionSave(submittedRevisions, editRevision) {
  if (state.settings?.hubMode !== 'client' || clientConnectionEditRevision !== editRevision
    || !String(state.settings?.hubUrl || '').trim() || clientConnectionHasDraft()
    || CLIENT_CONNECTION_FIELDS.some(field => hubDraftRevisions[field] !== submittedRevisions[field])) return;
  clientConnectionEditing = false;
  preserveSettingsPanelScroll(syncHubDraftFields);
}

function hubDraftFieldIsActive(field) {
  return !['hubHostPort', 'hubHostHttpsUrl'].includes(field) || state.settings?.hubMode === 'host';
}

function syncHubDraftDirty(field) {
  // Inactive fields stop affecting Save, but their drafts must survive mode switches.
  if (!hubDraftFieldIsActive(field)) return;
  const submittedRevision = hubSaveInFlightRevisions?.[field];
  if (submittedRevision !== undefined && hubDraftRevisions[field] > submittedRevision) {
    hubDraftDirty[field] = true;
    return;
  }
  const inputId = HUB_DRAFT_FIELDS.find(([name]) => name === field)?.[1];
  const input = inputId ? els[inputId] : null;
  const savedValue = state.settings?.[field];
  hubDraftDirty[field] = Boolean(input) && (
    normalizeHubDraftValue(field, input.value, savedValue) !== normalizeHubDraftValue(field, savedValue)
  );
}

function reconcileHubDraftDirtyState() {
  for (const [field] of HUB_DRAFT_FIELDS) {
    if (hubDraftDirty[field]) syncHubDraftDirty(field);
  }
}

function markHubDraftDirty(field) {
  const inputId = HUB_DRAFT_FIELDS.find(([name]) => name === field)?.[1];
  const input = inputId ? els[inputId] : null;
  if (!input) return;
  hubDraftRevisions[field] += 1;
  syncHubDraftDirty(field);
  if (CLIENT_CONNECTION_FIELDS.includes(field)) beginClientConnectionEdit();
  hubSaveError = false;
  syncHubConnectionUi();
  syncHubSaveButton();
}

function syncHubDraftFields() {
  reconcileHubDraftDirtyState();
  if (clientConnectionEditing) {
    for (const field of CLIENT_CONNECTION_FIELDS) syncHubDraftDirty(field);
  }
  for (const [field, inputId] of HUB_DRAFT_FIELDS) {
    const input = els[inputId];
    if (!input || hubDraftDirty[field] || (clientConnectionEditing && CLIENT_CONNECTION_FIELDS.includes(field))) continue;
    input.value = field === 'hubHostPort'
      ? String(state.settings?.hubHostPort || 17321)
      : state.settings?.[field] || '';
  }
  syncHubConnectionUi();
  syncHubSaveButton();
  const iconSelect = els.deviceIconInput;
  if (iconSelect && !iconSelect.disabled) {
    const localDevice = state.stats?.devices?.find(device => device.deviceId === state.settings?.deviceId);
    deviceIconsApi.populateDeviceIconSelect(iconSelect, t, localDevice?.deviceKind);
    iconSelect.value = deviceIconsApi.deviceIconKind(state.settings, { deviceId: state.settings?.deviceId, deviceKind: localDevice?.deviceKind });
    deviceIconsApi.syncDeviceIconSelect(iconSelect);
  }
}

// Keep this aligned with main's normalizeHubPort: dirty state must describe
// the value settings:update will actually persist, including its fallback.
function normalizeHubDraftPort(value, fallback = 17321) {
  const fallbackNumber = Math.floor(Number(fallback));
  const normalizedFallback = Number.isFinite(fallbackNumber) && fallbackNumber >= 1 && fallbackNumber <= 65535
    ? fallbackNumber
    : 17321;
  const number = Math.floor(Number(value));
  return String(Number.isFinite(number) && number >= 1 && number <= 65535 ? number : normalizedFallback);
}

function normalizeHubDraftValue(field, value, fallback) {
  if (field === 'hubHostPort') return normalizeHubDraftPort(value, fallback);
  if (field === 'secret') return String(value ?? '');
  return String(value ?? '').trim();
}

function hubDraftValuesFromInputs() {
  const values = {};
  for (const [field, inputId] of HUB_DRAFT_FIELDS) {
    if (!hubDraftFieldIsActive(field)) continue;
    // The client URL and secret only apply to (and are only visible in) client
    // mode; another mode's Save must not apply a pending client draft.
    if ((field === 'hubUrl' || field === 'secret') && state.settings?.hubMode !== 'client') continue;
    const input = els[inputId];
    if (!input) continue;
    values[field] = normalizeHubDraftValue(field, input.value, state.settings?.[field]);
  }
  return values;
}

function hubDraftValuesFromSettings() {
  const values = {};
  for (const [field] of HUB_DRAFT_FIELDS) {
    if (!hubDraftFieldIsActive(field)) continue;
    // The client URL and secret only apply to (and are only visible in) client
    // mode; another mode's Save must not apply a pending client draft.
    if ((field === 'hubUrl' || field === 'secret') && state.settings?.hubMode !== 'client') continue;
    values[field] = normalizeHubDraftValue(field, state.settings?.[field]);
  }
  return values;
}

function hubDraftHasChanges() {
  if (hubProfileAdding || hubProfileNameDraft !== null) return true;
  const draft = hubDraftValuesFromInputs();
  const saved = hubDraftValuesFromSettings();
  return Object.keys(draft).some((field) => draft[field] !== saved[field]);
}

function syncHubSaveButton() {
  if (!els.saveSettingsButton) return;
  const busy = hubSaveBusy;
  els.saveSettingsButton.disabled = busy || !hubDraftHasChanges();
  if (busy) els.saveSettingsButton.setAttribute('aria-busy', 'true');
  else els.saveSettingsButton.removeAttribute('aria-busy');
}

function reconcileHubDraftsAfterSave(submitted, submittedRevisions) {
  for (const [field, inputId] of HUB_DRAFT_FIELDS) {
    const input = els[inputId];
    if (!input) continue;
    if (!Object.prototype.hasOwnProperty.call(submitted, field)) continue;
    const current = normalizeHubDraftValue(field, input.value, submitted[field]);
    if (
      hubDraftRevisions[field] === submittedRevisions[field]
      && current === submitted[field]
    ) {
      hubDraftDirty[field] = false;
    }
  }
  syncHubDraftFields();
}

let settingsDomSyncPending = false;
// Tray-only mode already removes the Dock/taskbar entry, so the row is hidden
// rather than dimmed while it is on: the way back is the toggle directly above
// it, and a dead control adds nothing. Hiding is also what keeps it legible
// below tray-only mode — the only arrangement where this row would sit under
// that toggle's indented note is one where it is not on screen at all. The
// checked state is kept in settings so the preference survives the excursion.
function syncHideAppIconControl(showTrayIcon, trayMode) {
  if (!els.hideAppIconInput) return;
  // Windows drops the entry through setSkipTaskbar() and macOS through the
  // accessory activation policy. Electron exposes neither on Linux — the
  // toggle would save and change nothing — so the row is not offered there,
  // and starts hidden until appInfo says which platform this is.
  const platform = state.appInfo?.platform;
  const supported = platform === 'win32' || platform === 'darwin';
  const applies = supported && showTrayIcon && !trayMode;
  els.hideAppIconInput.checked = applies && state.settings.hideAppIcon === true;
  els.hideAppIconRow?.classList.toggle('hidden', !applies);
  els.hideAppIconOptions?.classList.toggle('hidden', !els.hideAppIconInput.checked);
}

const settingResetRows = [];

function settingResetControl(row) {
  return row.querySelector('.select-control-trigger')
    || row.querySelector('select, input:not([type="radio"]), input[type="radio"]:checked');
}

function syncSettingResetVisibility(button, control, hide) {
  if (!button) return;
  if (hide && document.activeElement === button) control?.focus({ preventScroll: true });
  button.hidden = hide;
}

function createSettingReset(row, heading, title, defaultValue, read, save) {
  const button = document.createElement('button');
  button.type = 'button';
  button.className = 'settings-reset-button';
  button.hidden = true;
  heading.append(button);
  let saving = false;
  const sync = () => {
    const control = settingResetControl(row);
    const hidden = !saving && (control?.disabled || (read() ?? defaultValue) === defaultValue);
    syncSettingResetVisibility(button, control, hidden);
    const setting = title.dataset.i18n ? t(title.dataset.i18n) : title.textContent;
    button.setAttribute('aria-label', t('settings.common.resetSetting', { setting }));
  };
  button.addEventListener('click', async () => {
    if (button.hidden || saving || settingResetControl(row)?.disabled) return;
    saving = true;
    button.setAttribute('aria-disabled', 'true');
    try {
      await save(defaultValue);
    } catch (_) {
      window.alert(t('settings.common.resetSettingFailed'));
    } finally {
      saving = false;
      button.removeAttribute('aria-disabled');
      sync();
    }
  });
  return sync;
}

function setupSettingResets() {
  const defaults = state.appInfo?.resettableSettingsDefaults || {};
  for (const heading of els.settingsPanel.querySelectorAll('[data-reset-setting]')) {
    const key = heading.dataset.resetSetting;
    if (defaults[key] === undefined) continue;
    const row = heading.closest('.settings-item');
    const title = heading.querySelector('.settings-item-title');
    let read = () => state.settings[key];
    let save = value => saveSettings({ [key]: value });
    if (key === 'edgeDockSide') {
      read = () => state.settings.edgeDockAllDisplays !== true && Number.isFinite(state.settings.edgeDockFloatingX)
        ? 'floating' : state.settings.edgeDockSide;
    }
    if (key === 'periodMonthMode') save = saveDefaultUsageRange;
    if (key === 'liveTokenRateScope') save = saveLiveTokenRateScope;
    if (key === 'limitsRefresh') {
      read = () => els.limitsRefreshInput.value;
      save = saveLimitsRefresh;
    }
    settingResetRows.push(createSettingReset(row, heading, title, defaults[key], read, save));
  }
}

function syncSettingResets() {
  for (const sync of settingResetRows) sync();
}

function addRenderedSettingReset(row, heading, title, key, itemId) {
  const defaults = state.appInfo?.resettableSettingsDefaults;
  const defaultValue = itemId === undefined ? defaults?.[key] : defaults?.[key]?.[itemId];
  if (defaultValue === undefined) return;
  heading.dataset.inspectorReset = itemId === undefined ? key : `${key}:${itemId}`;
  const read = () => itemId === undefined ? state.settings[key] : state.settings[key]?.[itemId];
  const save = value => saveSettings({ [key]: itemId === undefined ? value : { [itemId]: value } });
  createSettingReset(row, heading, title, defaultValue, read, save)();
}

function syncSettingsForm() {
  if (isRendererWindowHidden()) {
    // Native show precedes the visibility IPC. Keep saved appearance current
    // while hidden so the first tray/reopen frame cannot paint old fonts/title.
    applyAppearanceSettings(Object.assign({}, state.settings, ...pendingSettingsPatches, appearancePreview));
    applyVendorColorOverrides(state.settings.vendorColors);
    settingsDomSyncPending = true;
    return;
  }
  settingsDomSyncPending = false;
  setupLimitAccountPanels();
  applyVisibleSettingsAppearance();
  // Drives the header pin button as well as the Settings select, so it has to run
  // whenever the window is on screen — the pin button is reachable, and changes,
  // while the Settings panel is closed.
  syncWindowBehaviorControls();
  if (!isSettingsSurfaceVisible()) return;
  syncHubModeUi();
  if (els.languageInput) els.languageInput.value = currentLanguage();
  if (els.periodMonthModeInput) {
    els.periodMonthModeInput.value = fixedPeriodRangesApi.normalizeMonthMode(state.settings?.periodMonthMode);
    els.periodMonthModeInput.closest('.period-default-setting').classList.toggle('hidden', Boolean(state.settings.periodTabOrder?.length));
  }
  syncPeriodTabSettings();
  if (els.currencyInput) els.currencyInput.value = currentCurrency();
  syncCurrencyRateControls();
  syncNetworkProxyControls();
  syncHubDraftFields();
  els.limitsRefreshInput.value = state.settings.limitsRefreshMode === 'adaptive'
    ? 'adaptive'
    : String(LIMIT_REFRESH_OPTIONS.includes(Number(state.settings.limitsRefreshMs)) ? state.settings.limitsRefreshMs : 300000);
  els.showLimitSourceInput.checked = Boolean(state.settings.showLimitSource);
  els.maskLimitAccountEmailsInput.checked = Boolean(state.settings.maskLimitAccountEmails);
  const showLimitUsed = state.settings.showLimitUsed ? 'used' : 'remaining';
  for (const input of els.showLimitUsedInputs || []) input.checked = input.value === showLimitUsed;
  if (els.syncUploadIntervalInput) {
    const value = Number(state.settings.syncUploadIntervalMs);
    const allowed = Array.from(els.syncUploadIntervalInput.options, (option) => Number(option.value));
    els.syncUploadIntervalInput.value = String(allowed.includes(value) ? value : 0);
  }
  if (els.collectionCadenceInput) {
    const value = Number(state.settings.collectionIntervalMs);
    const allowed = [300000, 900000, 1800000];
    els.collectionCadenceInput.value = state.settings.collectionMode === 'smart'
      ? 'smart'
      : state.settings.collectionMode === 'interval'
        ? String(allowed.includes(value) ? value : 300000)
        : 'live';
  }
  if (els.wslScanInput) els.wslScanInput.checked = state.settings.wslScanEnabled === true;
  renderAutomaticAppUpdateControl();
  const exportAutoOn = Boolean(state.settings.exportAutoEnabled);
  const exportDir = state.settings.exportDir || '';
  if (els.exportAutoInput) els.exportAutoInput.checked = exportAutoOn;
  if (els.exportAutoDetails) els.exportAutoDetails.classList.toggle('hidden', !exportAutoOn);
  if (els.exportIntervalInput) els.exportIntervalInput.value = String(state.settings.exportIntervalMs || 60000);
  if (els.exportDirLabel) els.exportDirLabel.textContent = exportDir || t('settings.export.noFolder');
  if (els.exportAutoStatus) {
    const exportActive = exportAutoOn && Boolean(exportDir);
    els.exportAutoStatus.classList.toggle('hidden', !exportAutoOn);
    els.exportAutoStatus.classList.toggle('is-active', exportActive);
    els.exportAutoStatus.textContent = exportActive
      ? t('settings.export.statusActive')
      : t('settings.export.statusNeedsFolder');
  }
  renderWslPanel();
  const systemGlass = state.settings.systemGlass === false ? 'off' : 'system';
  for (const input of els.systemGlassInputs || []) input.checked = input.value === systemGlass;
  if (els.macBackdropInput) els.macBackdropInput.value = macBackdropApi.normalizeMacBackdropMode(state.settings.macBackdrop);
  const reduceMotion = motionPreferenceApi.normalize(state.settings.reduceMotion);
  for (const input of els.reduceMotionInputs || []) input.checked = input.value === reduceMotion;
  els.liveDotInput.checked = state.settings.showLiveDot !== false;
  els.toolIconsInput.checked = state.settings.showToolIcons !== false;
  els.titleIconInput.checked = state.settings.titleIconOnly === true;
  if (els.tokenNumberAnimationInput) {
    els.tokenNumberAnimationInput.value = tokenNumberAnimationApi.normalize(state.settings.tokenNumberAnimation);
  }
  els.showCompactTotalTokensInput.checked = state.settings.showCompactTotalTokens === true;
  els.showLiveTokenRateInput.checked = state.settings.showLiveTokenRate === true;
  if (els.liveTokenRateScopeInput) {
    els.liveTokenRateScopeInput.value = state.settings.liveTokenRateScope === 'device' ? 'device' : 'all';
  }
  const liveRateHasScope = state.settings.showLiveTokenRate === true
    && tokenRateApi.isSharedSyncMode(state.settings.hubMode);
  els.liveTokenRateScopeRow?.classList.toggle('hidden', !liveRateHasScope);
  if (els.compactTokenUnitsInput) {
    els.compactTokenUnitsInput.value = state.settings.compactTokenUnits === 'localized' ? 'localized' : 'western';
  }
  syncFontSettingsControls();
  els.compactTokenUnitsRow?.classList.toggle(
    'hidden',
    !supportsLocalizedCompactTokenUnits(currentLocale())
  );
  els.swapSettingsRefreshInput.checked = state.settings.settingsInTitlebar === true;
  els.discordRpcInput.checked = Boolean(state.settings.discordRpcEnabled);
  els.floatingBubbleInput.checked = state.settings.floatingBubbleEnabled === true;
  const floatingBubbleTrigger = state.settings.floatingBubbleTrigger === 'hover' ? 'hover' : 'click';
  for (const input of els.floatingBubbleTriggerInputs || []) input.checked = input.value === floatingBubbleTrigger;
  if (els.floatingBubbleContentInput) els.floatingBubbleContentInput.value = normalizeTrayContentValue(state.settings.floatingBubbleContent);
  els.floatingBubbleOptions?.classList.toggle('hidden', state.settings.floatingBubbleEnabled !== true);
  syncDockControls();
  const showTrayIcon = state.settings.showTrayIcon !== false;
  if (els.showTrayIconInput) els.showTrayIconInput.checked = showTrayIcon;
  els.trayModeInput.disabled = !showTrayIcon;
  els.trayModeInput.checked = showTrayIcon && Boolean(state.settings.trayMode);
  syncHideAppIconControl(showTrayIcon, els.trayModeInput.checked);
  els.trayContentInput.value = ['tokens', 'cost', 'both', 'tokensMonth', 'costMonth', 'bothMonth', 'tokensAll', 'costAll', 'bothAll', 'limitsAllSessions', 'liveTokenRate', 'bars', 'barsSession', 'barsWeekly', 'barsAllSessions', 'icon', 'custom'].includes(state.settings.trayContent) ? state.settings.trayContent : 'tokens';
  els.trayContentInput.disabled = false;
  els.showTrayProviderBadgeInput.checked = state.settings.showTrayProviderBadge === true;
  els.showTrayProviderBadgeInput.disabled = false;
  els.trayIconOptions?.classList.toggle('hidden', !showTrayIcon);
  els.trayOptions?.classList.toggle('hidden', !showTrayIcon || !state.settings.trayMode);
  refreshTrayComposers();
  syncWindowShortcutStatus();
  if (els.startAtLoginInput) {
    els.startAtLoginInput.disabled = !state.appInfo?.loginItemSupported;
    els.startAtLoginInput.checked = Boolean(state.settings.startAtLogin && state.appInfo?.loginItemSupported);
  }
  if (els.startupNote) {
    els.startupNote.textContent = t(state.appInfo?.loginItemSupported
      ? 'settings.startup.launchAtSignIn'
      : 'settings.startup.available');
  }
  els.glassInput.value = String(state.settings.glassOpacity ?? 35);
  for (const [key, mode] of nativeGlassTintSettings) {
    if (els[`${key}Input`]) els[`${key}Input`].value = String(macBackdropApi.normalizeLiquidGlassTint(state.settings[key], mode));
  }
  els.blurInput.value = String(state.settings.glassBlur ?? 0);
  if (els.backgroundImageOpacityInput) els.backgroundImageOpacityInput.value = String(state.settings.backgroundImageOpacity ?? defaultAppearance.backgroundImageOpacity);
  els.zoomInput.value = String(Math.round((Number(state.settings.zoomFactor) || 1) * 100));
  syncSliderRows();
  renderAntigravityStatus();
  renderWorkbuddyStatus();
  renderMimoStatus();
  renderViewPreferences();
  renderToolPreferences();
  renderLimitProviderCheckboxes();
  renderExternalProviderStatus('volcengine');
  renderExternalProviderStatus('kimi');
  for (const form of state.settings?.limitAccountForms || []) {
    if (limitProviderAccountGroup(form.id)) renderExternalProviderStatus(form.id);
  }
  renderSettingsSummaries();
  // TokenMeter 由本机账户管理页统一管理登录与凭据，不挂接 Electron 账户编辑器。
  buildAppearanceColorControls();
  renderTokscaleStatus();
  renderSettingsAppUpdateRow();
  renderCodexAccounts();
  renderCursorStatus();
  displaySettings?.sync();
  syncSettingResets();
}

function applyVisibleSettingsAppearance() {
  applySettingsTranslations();
  syncPeriodTabs();
  applyVendorColorOverrides(state.settings.vendorColors);
  applyAppearanceSettings(state.settings);
}

function enabledClientSet() {
  return new Set(String(state.settings.clients || '').split(',').map((s) => s.trim().toLowerCase()).filter(Boolean));
}

function hiddenHomeLimitProviderSet() {
  const hidden = limitProviderOrderApi.normalizeLimitProviderSelection(state.settings?.hiddenHomeLimitProviders || '', desktopLimitProviders());
  return new Set(hidden);
}

function homeLimitProviderOrderValue() {
  return state.settings?.homeLimitProviderOrder || state.settings?.limitProviderOrder;
}

function preferenceListForKind(kind) {
  if (kind === 'homeLimitProvider') return document.getElementById('homeLimitProviderList');
  return els.limitProviderCheckboxes;
}

function preferenceItemAttribute(kind) {
  if (kind === 'homeLimitProvider') return 'homeLimitProvider';
  return 'provider';
}

function preferenceRows(kind) {
  const list = preferenceListForKind(kind);
  const selector = kind === 'homeLimitProvider'
    ? '.home-limit-provider-row[data-home-limit-provider]'
    : ':scope > .limit-provider-row[data-provider]';
  return Array.from(list?.querySelectorAll(selector) || []);
}

function applyPreferenceOrder(kind, order) {
  const list = preferenceListForKind(kind);
  if (!list) return;
  const attr = preferenceItemAttribute(kind);
  const rowsById = new Map(preferenceRows(kind).map((row) => [row.dataset[attr], row]));
  // The first paint after drop must keep fixed controls below the sortable rows.
  const tail = list.querySelector(':scope > .settings-list-group-toggle, :scope > .settings-list-group');
  for (const id of order || []) {
    const row = rowsById.get(id);
    if (!row) continue;
    list.insertBefore(row, tail);
  }
}

function createPreferenceOrderHandle({ kind, id, label, count }) {
  const handle = document.createElement('button');
  handle.type = 'button';
  handle.className = 'preference-order-handle';
  handle.dataset.preferenceOrderHandle = kind;
  handle.setAttribute('aria-label', t('settings.home.reorderProvider', { name: label }));
  handle.setAttribute('aria-keyshortcuts', 'ArrowUp ArrowDown Home End');
  handle.disabled = count <= 1;
  // Main-screen lists keep the handle as both the visible reorder affordance
  // and the only pointer/keyboard entry point. The row listener below still
  // delegates the gesture to the shared controller.
  handle.addEventListener('keydown', (event) => onPreferenceOrderKeydown(event, kind, id));
  return handle;
}

// Main-screen rows retain their six-dot handle as the only drag surface while
// using the same thresholded controller as Collection and AI Tool Limits.
// Visibility/configuration controls and nested panels keep their own gestures.
const MAIN_PREFERENCE_DRAG_EXCLUDED = 'button:not(.preference-order-handle), input, select, textarea, a, label';

function createMainPreferenceRowDrag({ kind, rowSelector, idKey, settingKey }) {
  return rowDragControllerApi.createRowDragController({
    dragSort: verticalDragSortApi,
    getList: () => preferenceListForKind(kind),
    getScrollPanel: () => els.settingsPanel,
    rowSelector,
    idKey,
    dragExcluded: MAIN_PREFERENCE_DRAG_EXCLUDED,
    dragStartSelector: '.preference-order-handle',
    applyOrder: (order) => applyPreferenceOrder(kind, order),
    preserveScroll: preserveSettingsPanelScroll,
    mirrorOrder: (order) => {
      const value = order.join(',');
      state.settings = { ...state.settings, [settingKey]: value };
      return value;
    },
    persistOrder: (_order, _id, value) => void saveSettings({ [settingKey]: value }),
    requestRender: () => renderViewPreferences()
  });
}

const homeLimitProviderRowDrag = createMainPreferenceRowDrag({
  kind: 'homeLimitProvider',
  rowSelector: '.home-limit-provider-row[data-home-limit-provider]',
  idKey: 'homeLimitProvider',
  settingKey: 'homeLimitProviderOrder'
});

// The limit provider list drags from the whole row instead of a handle. The
// gesture itself is generic and lives in `rowDragController.js`; what stays
// here is the wiring to this list's DOM, ordering setting, and accordion.
//
// The checkbox, nested controls, and options panel own their clicks. The main
// disclosure button is deliberately the drag surface too: below the threshold
// it clicks, above it the drag suppresses that click.
const LIMIT_PROVIDER_DRAG_EXCLUDED = 'button:not(.limit-provider-main), input, select, textarea, a, .accordion-animated-container';

const limitProviderRowDrag = rowDragControllerApi.createRowDragController({
  dragSort: verticalDragSortApi,
  getList: () => els.limitProviderCheckboxes,
  getScrollPanel: () => els.settingsPanel,
  // Direct children only: disabled providers sit in their own group below.
  rowSelector: ':scope > .limit-provider-row[data-provider]',
  idKey: 'provider',
  dragExcluded: LIMIT_PROVIDER_DRAG_EXCLUDED,
  getExpanded: () => state.limitProviderSettingsExpanded,
  setExpanded: setLimitProviderSettingsExpanded,
  applyOrder: (order) => applyPreferenceOrder('provider', order),
  preserveScroll: preserveSettingsPanelScroll,
  mirrorOrder: (order) => {
    const value = limitProviderOrderWithEnabled(order);
    state.settings = { ...state.settings, limitProviderOrder: value };
    return value;
  },
  // Saved directly because the controller has already mirrored the order into
  // local state before a deferred repaint can run.
  persistOrder: (_order, _id, value) => void saveSettings({ limitProviderOrder: value }),
  requestRender: () => renderLimitProviderCheckboxes()
});

// 账户在小窗的「额度账户」统一管理。主画面只保留额度条的展示方式和分项选择。
const limitBarRow = document.getElementById('showLimitUsedLabel')?.closest('.settings-item');
const quotaItems = document.createElement('details');
quotaItems.className = 'quota-items';
function appendQuotaDisplaySettings(wrap) {
  if (limitBarRow) wrap.append(limitBarRow);
  const summary = document.createElement('summary');
  summary.className = 'main-view-link';
  summary.textContent = t('settings.limits.usageItems');
  quotaItems.replaceChildren(summary);
  for (const { id, label, settingsLabel } of homeLimitProviders()) {
    const items = limitProviderUsageItemRows(id);
    if (!items.length) continue;
    const section = limitProviderUsageItemsList(id, items);
    section.querySelector('.limit-provider-usage-items-title').textContent = settingsLabel || label;
    quotaItems.append(section);
  }
  if (quotaItems.childElementCount > 1) wrap.append(quotaItems);
}

function renderViewPreferences() {
  const inspector = els.mainViewInspector;
  if (!inspector || homeLimitProviderRowDrag.deferRender()) return;
  const focusedReset = document.activeElement?.matches('.settings-reset-button')
    ? document.activeElement.parentElement.dataset.inspectorReset
    : undefined;
  inspector.classList.toggle('is-subpage', Boolean(state.homeLimitProvidersOpen));
  if (state.homeLimitProvidersOpen) {
    inspector.replaceChildren(renderHomeLimitProviderList());
    return;
  }
  inspector.replaceChildren(renderHomeSettingsList());
  if (focusedReset && document.activeElement === document.body) {
    const heading = inspector.querySelector(`[data-inspector-reset="${CSS.escape(focusedReset)}"]`);
    const row = heading?.closest('.settings-item, .home-limit-status-setting') || heading?.parentElement;
    const target = heading?.querySelector('.settings-reset-button:not([hidden])')
      || (row && settingResetControl(row));
    target?.focus({ preventScroll: true });
  }
}

function homeLimitProviders() {
  const enabled = enabledLimitProviderSet();
  return limitProviderOrderApi
    .orderedLimitProviders(desktopLimitProviders(), homeLimitProviderOrderValue())
    .filter(({ id }) => enabled.has(id));
}

function setHomeLimitProvidersOpen(open) {
  state.homeLimitProvidersOpen = open;
  renderViewPreferences();
  const target = open ? '.main-view-back' : '.home-limit-providers-link';
  els.mainViewInspector?.querySelector(target)?.focus();
}

// The Home limits module's own options. Its provider list is long enough to
// get a page of its own inside the inspector, reached from the last row.
function renderHomeLimitSettings() {
  const wrap = document.createElement('div');
  wrap.className = 'settings-nested-list home-limit-settings';
  const displayRow = document.createElement('div');
  displayRow.className = 'settings-item home-limit-display-setting';
  const displayText = document.createElement('span');
  displayText.className = 'settings-item-text';
  const displayTitle = document.createElement('span');
  displayTitle.className = 'settings-item-title';
  displayTitle.textContent = t('settings.home.limitDisplayMode');
  displayText.append(displayTitle);
  const displayInput = document.createElement('select');
  // `default` follows the recommended layout; `rows` joins this list once a
  // newer layout replaces it as the recommendation.
  for (const mode of ['default', 'text', 'bars']) {
    const option = document.createElement('option');
    option.value = mode;
    option.textContent = t(`settings.home.limitDisplayMode.${mode}`);
    displayInput.append(option);
  }
  const storedDisplayMode = homeLimitDisplayMode();
  // `rows` is not offered while it is the recommendation, so Default stands for it.
  displayInput.value = storedDisplayMode === 'rows' ? 'default' : storedDisplayMode;
  displayInput.addEventListener('change', () => void saveSettings({ homeLimitDisplayMode: displayInput.value }));
  displayInput.setAttribute('aria-label', displayTitle.textContent);
  displayRow.append(displayText, displayInput);
  addRenderedSettingReset(displayRow, displayText, displayTitle, 'homeLimitDisplayMode');
  const statusLabel = document.createElement('div');
  statusLabel.className = 'checkbox-label home-limit-status-setting';
  const statusInput = document.createElement('input');
  statusInput.type = 'checkbox';
  statusInput.checked = state.settings?.showHomeLimitBars === true;
  statusInput.id = 'homeLimitBarsInput';
  const statusText = document.createElement('label');
  statusText.htmlFor = statusInput.id;
  statusText.textContent = t('settings.home.showLimitBars');
  statusInput.addEventListener('change', () => void saveSettings({ showHomeLimitBars: statusInput.checked }));
  statusText.className = 'settings-item-title';
  const statusCopy = document.createElement('span');
  statusCopy.className = 'settings-item-text';
  statusCopy.append(statusText);
  statusLabel.append(statusInput, statusCopy);
  addRenderedSettingReset(statusLabel, statusCopy, statusText, 'showHomeLimitBars');
  const providerNamesLabel = document.createElement('div');
  providerNamesLabel.className = 'checkbox-label home-limit-status-setting';
  const providerNamesInput = document.createElement('input');
  providerNamesInput.type = 'checkbox';
  const providerNamesRequired = state.settings?.showToolIcons === false;
  providerNamesInput.checked = providerNamesRequired || state.settings?.showHomeLimitProviderNames === true;
  providerNamesInput.disabled = providerNamesRequired;
  providerNamesInput.id = 'homeLimitProviderNamesInput';
  const providerNamesText = document.createElement('label');
  providerNamesText.htmlFor = providerNamesInput.id;
  providerNamesText.textContent = t('settings.home.showLimitProviderNames');
  const providerNamesCopy = document.createElement('span');
  providerNamesCopy.className = 'home-limit-provider-names-copy';
  providerNamesText.className = 'settings-item-title';
  const providerNamesHeading = document.createElement('span');
  providerNamesHeading.className = 'settings-item-text';
  providerNamesHeading.append(providerNamesText);
  providerNamesCopy.append(providerNamesHeading);
  if (providerNamesRequired) {
    const requiredReason = t('settings.home.providerNamesRequiredWithoutIcons');
    const requiredReasonText = document.createElement('span');
    requiredReasonText.id = 'homeLimitProviderNamesReason';
    requiredReasonText.className = 'home-limit-provider-names-reason';
    requiredReasonText.textContent = requiredReason;
    providerNamesCopy.append(requiredReasonText);
    providerNamesLabel.setAttribute('aria-description', requiredReason);
    providerNamesInput.setAttribute('aria-describedby', requiredReasonText.id);
  }
  providerNamesInput.addEventListener('change', async () => {
    await saveSettings({ showHomeLimitProviderNames: providerNamesInput.checked });
    renderHomeIfVisible();
  });
  providerNamesLabel.append(providerNamesInput, providerNamesCopy);
  addRenderedSettingReset(providerNamesLabel, providerNamesHeading, providerNamesText, 'showHomeLimitProviderNames');
  const countLabel = document.createElement('div');
  countLabel.className = 'settings-item home-limit-account-count-setting';
  const countText = document.createElement('span');
  countText.className = 'settings-item-text';
  const countTitle = document.createElement('span');
  countTitle.className = 'settings-item-title';
  countTitle.textContent = t('settings.home.limitAccountCount');
  countText.append(countTitle);
  const countInput = document.createElement('input');
  countInput.type = 'number';
  countInput.min = '1';
  countInput.max = '12';
  countInput.step = '1';
  countInput.inputMode = 'numeric';
  countInput.value = String(state.settings?.homeLimitAccountCount ?? 3);
  countInput.addEventListener('change', async () => {
    await saveSettings({ homeLimitAccountCount: Number(countInput.value) });
    renderHomeIfVisible();
  });
  countInput.setAttribute('aria-label', countTitle.textContent);
  countLabel.append(countText, countInput);
  addRenderedSettingReset(countLabel, countText, countTitle, 'homeLimitAccountCount');
  const providers = homeLimitProviders();
  const hidden = hiddenHomeLimitProviderSet();
  const link = document.createElement('button');
  link.type = 'button';
  link.className = 'main-view-link home-limit-providers-link';
  const linkTitle = document.createElement('span');
  linkTitle.className = 'main-view-link-title';
  linkTitle.textContent = t('settings.home.limitProviders');
  const linkMeta = document.createElement('span');
  linkMeta.className = 'main-view-link-meta';
  linkMeta.textContent = String(providers.filter(({ id }) => !hidden.has(id)).length);
  link.append(linkTitle, linkMeta);
  link.addEventListener('click', () => setHomeLimitProvidersOpen(true));
  wrap.append(displayRow, statusLabel, providerNamesLabel, countLabel, link);
  return wrap;
}

function renderHomeLimitProviderList() {
  const page = document.createElement('div');
  page.className = 'main-view-subpage';
  const back = document.createElement('button');
  back.type = 'button';
  back.className = 'main-view-back';
  back.textContent = t('views.home');
  back.addEventListener('click', () => setHomeLimitProvidersOpen(false));
  const title = document.createElement('strong');
  title.className = 'main-view-subpage-title';
  title.textContent = t('settings.home.limitProviders');
  const wrap = document.createElement('div');
  wrap.id = 'homeLimitProviderList';
  wrap.className = 'settings-nested-list home-limit-provider-list';
  const hidden = hiddenHomeLimitProviderSet();
  const enabled = enabledLimitProviderSet();
  const providers = limitProviderOrderApi
    .orderedLimitProviders(desktopLimitProviders(), homeLimitProviderOrderValue())
    .filter(({ id }) => enabled.has(id));
  const hasCustomOrder = Boolean(state.settings?.homeLimitProviderOrder);
  const header = document.createElement('div');
  header.className = 'settings-note-row home-limit-provider-header';
  const note = document.createElement('p');
  note.className = 'settings-note';
  note.textContent = t('settings.home.limitProvidersNote');
  const headerActions = document.createElement('div');
  headerActions.className = 'tool-header-actions';
  const reset = document.createElement('button');
  reset.type = 'button';
  reset.className = 'tool-header-action';
  reset.textContent = '↺';
  reset.setAttribute('aria-label', t('settings.views.resetOrder'));
  reset.disabled = !hasCustomOrder;
  reset.addEventListener('click', () => void resetHomeLimitProviderOrder());
  headerActions.append(reset);
  header.append(note, headerActions);
  wrap.append(header);
  for (const { id, label, settingsLabel } of providers) {
    const isHidden = hidden.has(id);
    const row = document.createElement('div');
    row.className = 'home-limit-provider-row';
    row.dataset.homeLimitProvider = id;
    row.classList.toggle('is-hidden', isHidden);
    const labelGroup = document.createElement('div');
    labelGroup.className = 'tool-preference-label';
    const name = document.createElement('div');
    name.className = 'tool-preference-name';
    name.textContent = settingsLabel || label;
    labelGroup.append(name);
    const visibility = document.createElement('button');
    visibility.type = 'button';
    visibility.className = `tool-visibility-button${isHidden ? ' is-hidden' : ''}`;
    visibility.setAttribute('aria-label', t(isHidden ? 'settings.home.showProvider' : 'settings.home.hideProvider', { name: settingsLabel || label }));
    visibility.setAttribute('aria-pressed', String(!isHidden));
    visibility.addEventListener('click', () => onHomeLimitProviderVisibilityToggle(id));
    const handle = createPreferenceOrderHandle({ kind: 'homeLimitProvider', id, label: settingsLabel || label, count: providers.length });
    const actions = document.createElement('div');
    actions.className = 'tool-preference-actions';
    actions.append(visibility, handle);
    row.append(labelGroup, actions);
    row.addEventListener('pointerdown', (event) => homeLimitProviderRowDrag.startRowDrag(event, id));
    wrap.append(row);
  }
  page.append(back, title, wrap);
  return page;
}

function renderHomeSettingsList() {
  const wrap = renderHomeLimitSettings();
  wrap.id = 'homeSettingsList';
  appendQuotaDisplaySettings(wrap);

  const vendorColors = document.createElement('div');
  vendorColors.id = 'homeSettingsFooter';
  vendorColors.className = 'checkbox-label settings-item';
  const vendorColorsText = document.createElement('span');
  vendorColorsText.className = 'settings-item-text';
  const vendorColorsTitle = document.createElement('label');
  vendorColorsTitle.className = 'settings-item-title';
  vendorColorsTitle.htmlFor = 'homeVendorColorsInput';
  vendorColorsTitle.textContent = t('settings.home.vendorColors');
  vendorColorsText.append(vendorColorsTitle);
  const vendorColorsInput = document.createElement('input');
  vendorColorsInput.id = 'homeVendorColorsInput';
  vendorColorsInput.type = 'checkbox';
  vendorColorsInput.checked = homeVendorColorsEnabled();
  vendorColorsInput.addEventListener('change', () => void saveSettings({ homeVendorColors: vendorColorsInput.checked }));
  vendorColors.append(vendorColorsText, vendorColorsInput);
  addRenderedSettingReset(vendorColors, vendorColorsText, vendorColorsTitle, 'homeVendorColors');
  wrap.append(vendorColors);
  return wrap;
}

function localDevice() {
  return clientHealthPresentationApi.exactDevice(state.stats, state.settings?.deviceId);
}

function localClientStatus() {
  return localDevice()?.clientStatus || {};
}

function localClientHealth() {
  return localDevice()?.clientHealth || null;
}

// Single entry point for the tool detail accordion, mirroring the limits
// list: the drag gesture collapses and restores it too, so the class and aria
// bookkeeping cannot live inside the disclosure's own click handler.
function setClientHealthExpanded(clientId, options = {}) {
  state.clientHealthExpanded = clientId || '';
  const rows = els.clientDisplayList?.querySelectorAll('.tool-preference-row[data-client]') || [];
  for (const row of rows) {
    const disclosure = row.querySelector('.tool-preference-main');
    const container = row.querySelector(':scope > .accordion-animated-container');
    if (!disclosure || !container) continue;
    const open = row.dataset.client === state.clientHealthExpanded;
    // Filled here rather than during the repaint. Only one row can be open, so
    // building all of them cost 219 of the list's 552 nodes — 40% of its DOM,
    // rebuilt every stats tick — to render nothing. A panel already filled is
    // left alone so a collapse still has something to animate.
    if (open) {
      const force = options.refreshPlaceholder === true
        && (row.dataset.client === 'antigravity'
          || !clientHealthPresentationApi.hasClientHealth(localClientHealth(), row.dataset.client));
      loadClientSources(row.dataset.client, { force });
      if (container.childElementCount === 0) {
        fillClientHealthPanel(container, row.dataset.client);
      }
    }
    disclosure.setAttribute('aria-expanded', String(open));
    row.classList.toggle('expanded', open);
    container.classList.toggle('hidden', !open);
  }
}

// This client's numbers across the three periods, straight off the stats the app
// already renders everywhere else. No new wire field and no new collection —
// the panel just puts them side by side, which is the whole point.
function clientPeriodUsage(clientId) {
  return clientHealthPresentationApi.clientPeriodUsage(localDevice(), clientId);
}

// Where this machine looks for each tool's data. A check id answers "which kind
// of root", but "did I install it somewhere else" needs the path itself — and a
// path only exists on the machine that probed it, so it comes over IPC rather
// than the wire. Probe only the open client and cache it for this health
// snapshot: a panel is rebuilt on every stats tick, and refetching made the
// paths flicker back to bare ids. The health envelope's observedAt changes
// only when a full source probe completes, so it refreshes path existence once
// per snapshot without spending IPC on progressive previews that carry the old
// envelope.
function clientSourcesIdentity(clientId) {
  const id = String(clientId || '');
  const health = localClientHealth();
  const tracked = enabledClientSet().has(id);
  return clientSourceCacheApi.clientSourceIdentity({
    deviceId: localDevice()?.deviceId,
    clientId: id,
    observedAt: health?.observedAt,
    tracked,
    // The health envelope timestamp is shared by every client. Only use it
    // when this client has its own health entry; otherwise unrelated client
    // updates must not invalidate this client's source probe cache.
    hasObservation: clientHealthPresentationApi.hasClientHealth(health, id)
  });
}

function exactLocalClientSources(clientId) {
  return clientSourceCacheApi.readClientSources(
    state.clientSources,
    clientSourcesIdentity(clientId)
  );
}

function localClientSources(clientId) {
  const identity = clientSourcesIdentity(clientId);
  const exactSources = exactLocalClientSources(clientId);
  const key = clientSourceCacheApi.clientSourceRequestKey(identity);
  const pendingSources = key && (state.clientSourcesKey === key
    || (qoderDisplayApi.isQoder(clientId) && state.clientSourcesKey === clientSourcesPanelKey('qoder')));
  const sources = pendingSources
    ? (exactSources ?? clientSourceCacheApi.readLatestClientSources(state.clientSources, identity) ?? [])
      .map((source) => ({ ...source, exists: false, pending: true }))
    : exactSources;
  const detectedInWsl = localDevice()?.wslStatus?.detected?.includes(clientId);
  if (!detectedInWsl) return sources;
  return [...(sources || []), { id: 'wsl-home', dir: '', exists: true }];
}

function clientSourcesPanelIds(clientId) {
  return clientId === 'qoder' ? qoderDisplayApi.IDS : [String(clientId || '')];
}

function clientSourcesPanelKey(clientId) {
  const keys = clientSourcesPanelIds(clientId).map(id => clientSourceCacheApi.clientSourceRequestKey(clientSourcesIdentity(id)));
  return keys.every(Boolean) ? (keys.length === 1 ? keys[0] : JSON.stringify(keys)) : '';
}

function loadUntrackedClientsWithData(localUsage = clientHealthPresentationApi.clientIdsWithUsage([localDevice()])) {
  if (!state.settings || els.settingsPanel?.classList.contains('hidden') || !state.settingsSections?.tools) return;
  const enabled = enabledClientSet();
  const untracked = KNOWN_CLIENTS.map(({ id }) => id).filter((id) => !enabled.has(id));
  const pathsKey = JSON.stringify([state.settings.customScanPaths || {}, Boolean(state.settings.wslScanEnabled)]);
  if (!untracked.length) {
    state.untrackedWithDataPathsKey = pathsKey;
    state.untrackedWithDataProbed = new Set();
    state.untrackedWithData = [];
    return;
  }
  if (
    state.untrackedWithDataPathsKey === pathsKey
    && state.untrackedWithDataProbed
    && untracked.every((id) => localUsage.has(id) || state.untrackedWithDataProbed.has(id))
  ) {
    return;
  }
  const request = ++state.untrackedWithDataRequest;
  state.untrackedWithDataPathsKey = pathsKey;
  state.untrackedWithDataProbed = new Set(untracked);
  void window.tokenMonitor?.untrackedClientsWithData?.().then((clients) => {
    if (state.untrackedWithDataRequest !== request) return;
    const next = Array.isArray(clients) ? clients : [];
    if (next.join(',') === state.untrackedWithData.join(',')) return;
    state.untrackedWithData = next;
    renderToolPreferences();
  }).catch(() => {
    if (state.untrackedWithDataRequest === request) state.untrackedWithDataProbed = null;
  });
}

function loadClientSources(clientId, options = {}) {
  if (!window.tokenMonitor?.clientSources) return false;
  const panelId = state.clientHealthExpanded === 'qoder' && qoderDisplayApi.isQoder(clientId) ? 'qoder' : clientId;
  const ids = clientSourcesPanelIds(panelId);
  const identities = ids.map(clientSourcesIdentity);
  const key = clientSourcesPanelKey(panelId);
  if (!key) return false;
  if (!options.force && state.clientSourcesKey === key) return true;
  if (!options.force && identities.every(identity => clientSourceCacheApi.readClientSources(state.clientSources, identity) !== null)) return false;
  state.clientSourcesKey = key;
  const request = ++state.clientSourcesRequest;
  void Promise.all(ids.map(id => window.tokenMonitor?.clientSources?.(id))).then((results) => {
    if (results.some(result => !result || typeof result !== 'object')) throw new TypeError('Invalid client source result');
    if (state.clientSourcesRequest !== request || state.clientSourcesKey !== key) return;
    for (let index = 0; index < identities.length; index += 1) {
      clientSourceCacheApi.writeClientSources(state.clientSources, identities[index], Array.isArray(results[index].sources) ? results[index].sources : []);
    }
    state.clientSourcesKey = '';
    refillOpenClientHealthPanel();
  }).catch(() => {
    if (state.clientSourcesRequest !== request || state.clientSourcesKey !== key) return;
    state.clientSourcesKey = '';
    refillOpenClientHealthPanel();
  });
  return true;
}

function refillOpenClientHealthPanel() {
  const clientId = state.clientHealthExpanded;
  if (!clientId) return;
  const row = els.clientDisplayList?.querySelector(`.tool-preference-row[data-client="${CSS.escape(clientId)}"]`);
  const container = row?.querySelector(':scope > .accordion-animated-container');
  if (container) fillClientHealthPanel(container, clientId);
}

// Everything the panel draws beyond the health record itself: the numbers the
// app already renders elsewhere, and this machine's own paths.
function clientHealthDetailFor(clientId) {
  return clientId === 'qoder'
    ? qoderDisplayApi.healthDetail(qoderDisplayApi.IDS.map(id => ({ id, detail: clientEditionHealthDetail(id) })))
    : clientEditionHealthDetail(clientId);
}

function clientEditionHealthDetail(clientId) {
  const options = {
    usage: clientPeriodUsage(clientId),
    sources: localClientSources(clientId)?.filter(source => source.id !== 't3-antigravity-acp'),
    collectionState: !enabledClientSet().has(clientId) ? 'notTracked'
      : localClientStatus()[clientId] === 'active' ? 'direct' : 'waiting'
  };
  const detail = clientHealthPresentationApi.clientHealthDetail(localClientHealth(), clientId, options);
  if (detail) return detail;
  return clientHealthPresentationApi.clientHealthPlaceholderDetail(options);
}

function sameRenderedNode(current, next) {
  if (current.nodeType !== next.nodeType) return false;
  if (current.nodeType !== Node.ELEMENT_NODE) return true;
  if (current.tagName !== next.tagName || current.className !== next.className || current.id !== next.id) return false;
  const currentAction = current.dataset?.healthAction || '';
  const nextAction = next.dataset?.healthAction || '';
  return currentAction === nextAction;
}

function patchRenderedNode(current, next) {
  if (current.nodeType === Node.TEXT_NODE) {
    if (current.nodeValue !== next.nodeValue) current.nodeValue = next.nodeValue;
    return;
  }
  for (const name of current.getAttributeNames()) {
    if (!next.hasAttribute(name)) current.removeAttribute(name);
  }
  for (const name of next.getAttributeNames()) {
    const value = next.getAttribute(name);
    if (current.getAttribute(name) !== value) current.setAttribute(name, value);
  }
  if (current instanceof HTMLInputElement && current.type === 'checkbox'
    && (current.id.startsWith('codexDots') || current.id.startsWith('toolTrackEnabled-qoder') || current.id === 'qoderSeparateDisplay')) {
    current.checked = next.checked;
  }
  const currentChildren = Array.from(current.childNodes);
  const nextChildren = Array.from(next.childNodes);
  for (let index = 0; index < nextChildren.length; index += 1) {
    const currentChild = currentChildren[index];
    const nextChild = nextChildren[index];
    if (!currentChild) {
      current.append(nextChild);
    } else if (sameRenderedNode(currentChild, nextChild)) {
      patchRenderedNode(currentChild, nextChild);
    } else {
      currentChild.replaceWith(nextChild);
    }
  }
  for (let index = nextChildren.length; index < currentChildren.length; index += 1) {
    currentChildren[index].remove();
  }
}

function fillClientHealthPanel(container, clientId) {
  const detail = clientHealthDetailFor(clientId);
  if (!detail) return;
  const next = clientHealthPanel(detail, clientId);
  const current = container.firstElementChild;
  if (current && sameRenderedNode(current, next)) patchRenderedNode(current, next);
  else container.replaceChildren(next);
}

// Home-relative so the panel does not print the user's account name back at
// them; absolute paths remain local and are never added to the health record.
function friendlyPath(dir) {
  return clientHealthPresentationApi.friendlyPath(dir, state.appInfo?.homeDir, state.appInfo?.platform);
}

let customScanPathMutationQueue = Promise.resolve();

function customScanPathsForClient(clientId) {
  const paths = state.settings?.customScanPaths?.[clientId];
  return Array.isArray(paths) ? paths : [];
}

function queueCustomScanPathMutation(operation) {
  const queued = customScanPathMutationQueue.then(operation, operation);
  // A rejected mutation must not poison the queue. The caller still receives
  // the original result while the retained tail always permits the next edit.
  customScanPathMutationQueue = queued.catch(() => {});
  return queued;
}

function customScanPathErrorKey(error) {
  const message = String(error?.message || error || '');
  if (message.includes('custom-scan-path-limit-per-client')) {
    return 'settings.tools.health.customSourcePerClientLimit';
  }
  if (message.includes('custom-scan-path-limit-global')) {
    return 'settings.tools.health.customSourceGlobalLimit';
  }
  return 'settings.tools.health.customSourceError';
}

function mutateCustomScanPaths(clientId, mutation, options = {}) {
  return queueCustomScanPathMutation(async () => {
    try {
      // Read inside the queue so every operation starts from the settings
      // returned by the preceding save, including edits for another client.
      const current = customScanPathsForClient(clientId);
      const next = mutation(current);
      if (!Array.isArray(next)) return;
      const customScanPaths = { ...(state.settings?.customScanPaths || {}) };
      if (next.length > 0) customScanPaths[clientId] = next;
      else delete customScanPaths[clientId];
      const patch = { customScanPaths };
      if (options.enableClient === true) {
        const tracked = enabledClientSet();
        if (!tracked.has(clientId)) patch.clients = [...tracked, clientId].join(',');
      }
      await saveSettings(patch);
      state.customScanPathErrors.delete(clientId);
      resetClientSourceProbe(clientId);
      loadClientSources(clientId, { force: true });
      refillOpenClientHealthPanel();
    } catch (error) {
      state.customScanPathErrors.set(clientId, customScanPathErrorKey(error));
      refillOpenClientHealthPanel();
    }
  });
}

function customSourceIcon(kind) {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('viewBox', '0 0 16 16');
  svg.setAttribute('aria-hidden', 'true');
  const first = document.createElementNS(svg.namespaceURI, 'path');
  first.setAttribute('d', kind === 'add' ? 'M8 3v10' : 'M4 4l8 8');
  const second = document.createElementNS(svg.namespaceURI, 'path');
  second.setAttribute('d', kind === 'add' ? 'M3 8h10' : 'M12 4l-8 8');
  svg.append(first, second);
  return svg;
}

function resetClientSourceProbe(clientId) {
  state.clientSources?.entries?.delete(clientId);
  state.clientSourcesKey = '';
  state.clientSourcesRequest += 1;
}

async function addCustomScanPath(clientId) {
  try {
    const result = await window.tokenMonitor?.pickCustomScanPath?.(clientId);
    if (result?.canceled) return;
    if (!result?.ok || !result.dir) throw new Error(result?.error || 'pick-failed');
    await mutateCustomScanPaths(clientId, (current) => (
      current.includes(result.dir) ? null : [...current, result.dir]
    ), { enableClient: true });
  } catch (error) {
    state.customScanPathErrors.set(clientId, customScanPathErrorKey(error));
    refillOpenClientHealthPanel();
  }
}

async function removeCustomScanPath(clientId, dir) {
  await mutateCustomScanPaths(clientId, (current) => {
    const remaining = current.filter((entry) => entry !== dir);
    return remaining.length === current.length ? null : remaining;
  });
}

// Values are formatted here and nowhere else — the presentation helper returns
// three semantic groups containing only raw numbers, timestamps and i18n keys.
function codexDotsSettingState(key) {
  let checked = key === 'codexDotsEnabled' ? state.settings?.[key] === true : state.settings?.[key] !== false;
  let pending = false;
  for (const patch of pendingSettingsPatches) {
    if (!Object.prototype.hasOwnProperty.call(patch, key)) continue;
    checked = patch[key] === true;
    pending = true;
  }
  return { checked, pending };
}

function clientHealthGroup(group, notes, clientId) {
  const section = document.createElement('section');
  section.className = `tool-health-group tool-health-group-${group.id}`;
  const heading = document.createElement('h4');
  heading.className = 'tool-health-group-title';
  heading.textContent = t(group.key);
  const body = document.createElement('div');
  body.className = 'tool-health-group-body';

  if (group.id === 'source') {
    section.append(heading);
    const summaryRow = document.createElement('div');
    summaryRow.className = 'tool-health-source-summary-row';
    const summary = document.createElement('div');
    summary.className = 'tool-health-group-summary';
    summary.textContent = t(`settings.tools.health.source.${group.state}`, {
      detected: group.detectedCount,
      checked: group.checkedCount
    });
    summaryRow.append(summary);
    if (state.appInfo?.customScanClientIds?.includes(clientId)) {
      const addSource = document.createElement('button');
      addSource.type = 'button';
      addSource.className = 'tool-health-source-control tool-health-source-add';
      addSource.setAttribute('aria-label', t('settings.tools.health.addCustomSource')
        + (clientId === 'qoder' ? ` · ${t('settings.tools.qoder.global')}` : ''));
      addSource.append(customSourceIcon('add'));
      const label = document.createElement('span');
      label.textContent = addSource.getAttribute('aria-label');
      addSource.append(label);
      addSource.addEventListener('click', () => { void addCustomScanPath(clientId); });
      summaryRow.append(addSource);
    }
    body.append(summaryRow);
    const customSourceError = state.customScanPathErrors.get(clientId);
    if (customSourceError) {
      const error = document.createElement('div');
      error.className = 'tool-health-group-meta tool-health-source-error';
      error.setAttribute('role', 'status');
      error.textContent = t(customSourceError);
      body.append(error);
    }
    if (group.checks.length > 0) {
      const list = document.createElement('div');
      list.className = 'tool-health-checks';
      for (const check of group.checks) {
        const paths = check.paths?.length ? check.paths : [{ dir: '', exists: check.exists }];
        for (const pathInfo of paths) {
          const row = document.createElement('div');
          row.className = 'tool-health-check-row';
          const chip = document.createElement('code');
          chip.className = `tool-health-check${pathInfo.exists ? ' found' : pathInfo.pending ? ' pending' : ''}`;
          chip.textContent = pathInfo.dir ? friendlyPath(pathInfo.dir) : check.id;
          if (pathInfo.dir) chip.setAttribute('aria-label', pathInfo.dir);
          row.append(chip);
          if (pathInfo.custom) {
            const remove = document.createElement('button');
            remove.type = 'button';
            remove.className = 'tool-health-source-control tool-health-source-remove';
            remove.setAttribute('aria-label', t('settings.tools.health.removeCustomSource'));
            remove.setAttribute('aria-label', `${remove.getAttribute('aria-label')}: ${friendlyPath(pathInfo.dir)}`);
            remove.append(customSourceIcon('remove'));
            remove.addEventListener('click', () => { void removeCustomScanPath(clientId, pathInfo.dir); });
            row.append(remove);
          }
          list.append(row);
        }
      }
      body.append(list);
    }
  } else if (group.id === 'collection') {
    const summary = document.createElement('div');
    summary.className = 'tool-health-group-summary';
    summary.textContent = t(`settings.tools.health.sync.${group.state}`);
    body.append(summary);
    if (clientId === 'codex' && !state.settings?.nativeClients) {
      const row = document.createElement('label');
      row.className = 'checkbox-label codex-dots-setting';
      const label = document.createElement('span');
      label.textContent = t('settings.tools.codexDots');
      const input = document.createElement('input');
      input.id = 'codexDotsInput';
      input.type = 'checkbox';
      const collectionState = codexDotsSettingState('codexDotsEnabled');
      input.checked = collectionState.checked;
      input.disabled = collectionState.pending;
      input.setAttribute('aria-describedby', 'codexDotsNote');
      input.addEventListener('change', async () => {
        if (codexDotsSettingState('codexDotsEnabled').pending) return;
        input.disabled = true;
        try {
          await saveSettings({ codexDotsEnabled: input.checked });
        } catch (_) {
          input.checked = state.settings?.codexDotsEnabled === true;
        } finally {
          input.disabled = false;
          refillOpenClientHealthPanel();
        }
      });
      const note = document.createElement('div');
      note.id = 'codexDotsNote';
      note.className = 'tool-health-group-meta';
      note.textContent = t('settings.tools.codexDotsNote');
      row.append(label, input);
      const visibility = document.createElement('label');
      visibility.className = 'checkbox-label codex-dots-setting';
      const visibilityLabel = document.createElement('span');
      visibilityLabel.textContent = t('settings.tools.codexDotsVisible');
      const visibilityInput = document.createElement('input');
      visibilityInput.id = 'codexDotsVisibleInput';
      visibilityInput.type = 'checkbox';
      const visibilityState = codexDotsSettingState('codexDotsVisible');
      visibilityInput.checked = visibilityState.checked;
      visibilityInput.disabled = visibilityState.pending;
      visibilityInput.setAttribute('aria-describedby', 'codexDotsNote');
      visibilityInput.addEventListener('change', async () => {
        if (codexDotsSettingState('codexDotsVisible').pending) return;
        visibilityInput.disabled = true;
        try {
          await saveSettings({ codexDotsVisible: visibilityInput.checked });
        } catch (_) {
          visibilityInput.checked = state.settings?.codexDotsVisible !== false;
        } finally {
          visibilityInput.disabled = false;
          refillOpenClientHealthPanel();
        }
      });
      visibility.append(visibilityLabel, visibilityInput);
      const dots = document.createElement('div');
      dots.className = 'codex-dots-settings';
      dots.append(row, visibility, note);
      body.append(dots);
    }
    const stamps = [
      ['lastAttemptAt', 'settings.tools.health.lastAttempt'],
      ['lastSuccessAt', 'settings.tools.health.lastSuccess']
    ];
    for (const [field, key] of stamps) {
      const stamp = group[field];
      if (!stamp) continue;
      const elapsed = Math.max(0, Date.now() - (Date.parse(stamp) || Date.now()));
      const meta = document.createElement('div');
      meta.className = 'tool-health-group-meta';
      meta.textContent = t(key, { time: formatAgo(elapsed) });
      body.append(meta);
    }
  } else {
    if (group.periods) {
      const usage = document.createElement('div');
      usage.className = 'tool-health-usage';
      for (const entry of group.periods) {
        const cell = document.createElement('div');
        cell.className = 'tool-health-usage-cell';
        const head = document.createElement('span');
        head.className = 'tool-health-usage-label';
        head.textContent = t(`trayComposer.period.${entry.period}`);
        const amount = document.createElement('span');
        amount.className = 'tool-health-usage-value';
        amount.textContent = formatCompact(entry.tokens);
        cell.append(head, amount);
        if (entry.cost > 0) {
          const cost = document.createElement('span');
          cost.className = 'tool-health-usage-cost';
          cost.textContent = formatCost(entry.cost);
          cell.append(cost);
        }
        usage.append(cell);
      }
      body.append(usage);
    } else {
      const tokens = document.createElement('div');
      tokens.className = 'tool-health-group-summary';
      tokens.textContent = t('settings.tools.health.tokensValue', { tokens: formatCompact(group.tokens) });
      body.append(tokens);
    }
    if (group.lastActivityDay) {
      const activity = document.createElement('div');
      activity.className = 'tool-health-group-meta';
      activity.textContent = t('settings.tools.health.lastActivityValue', {
        relative: relativeDayLabel(group.lastActivityDay),
        day: group.lastActivityDay
      });
      body.append(activity);
    }
  }

  for (const note of notes) {
    const line = document.createElement('div');
    line.className = `tool-health-note-line tone-${note.tone}`;
    line.textContent = `${note.clientId ? (note.clientId === 'qoder' ? t('settings.tools.qoder.global') : 'CN') + ': ' : ''}${t(`settings.tools.health.code.${note.code}`)}`;
    body.append(line);
  }
  if (group.id !== 'source') section.append(heading);
  section.append(body);
  return section;
}

function localDayKey(date = new Date()) {
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
}

// Days come from the daily history buckets, which are local dates — the same
// boundary computePeriodWindows() rolls "today" over on. A day in the future
// (a clock that moved) has no honest phrase, so it stays a plain date.
function relativeDayLabel(day) {
  const today = localDayKey();
  if (day === today) return t('settings.tools.health.day.today');
  const parsed = Date.parse(`${day}T00:00:00`);
  if (!Number.isFinite(parsed)) return day;
  const days = Math.round((Date.parse(`${today}T00:00:00`) - parsed) / 86400000);
  if (days === 1) return t('settings.tools.health.day.yesterday');
  if (days > 1) return t('settings.tools.health.day.daysAgo', { n: days });
  return day;
}

function clientHealthActions(clientId, detail) {
  const actions = document.createElement('div');
  actions.className = 'tool-health-actions';
  const button = (labelKey, onClick) => {
    const control = document.createElement('button');
    control.type = 'button';
    control.className = 'tool-health-action';
    control.textContent = t(labelKey);
    control.addEventListener('click', onClick);
    actions.append(control);
    return control;
  };
  const syncLockBlocked = clientId === 'antigravity'
    && detail?.notes?.some((note) => note.code === 'sync-lock-present');
  // The detail is already bound to the exact local device. Renderer mode is a
  // transport state (`local`/`sync`), not topology, so host and client collectors
  // expose the same targeted capability through preload.
  if (enabledClientSet().has(clientId)
    && localDevice()
    && typeof window.tokenMonitor?.rescanClient === 'function') {
    const rescanState = state.clientRescans.snapshot(clientId);
    const feedback = document.createElement('span');
    feedback.className = 'tool-health-action-feedback';
    feedback.dataset.healthAction = 'rescan-feedback';
    feedback.setAttribute('role', 'status');
    feedback.setAttribute('aria-live', 'polite');
    const feedbackCode = rescanState.feedbackCode;
    feedback.textContent = feedbackCode
      ? t(feedbackCode === 'rescan-failed'
        ? 'settings.tools.health.rescanFailed'
        : `settings.tools.health.repairFeedback.${feedbackCode}`)
      : '';
    if (syncLockBlocked && typeof window.tokenMonitor?.repairClientSyncLock === 'function') {
      const repair = button(
        rescanState.pending ? 'settings.tools.health.repairing' : 'settings.tools.health.repairAndRescan',
        async () => {
          if (!window.confirm(t('settings.tools.health.repairConfirm'))) return;
          const requestId = state.clientRescans.begin(clientId);
          let result = { ok: false, code: 'repair-failed' };
          try {
            result = await window.tokenMonitor.repairClientSyncLock(clientId);
            if (result?.ok === true) loadClientSources(clientId, { force: true });
          } catch (_) {
            result = { ok: false, code: 'repair-failed' };
          } finally {
            state.clientRescans.finish(clientId, requestId, result?.ok === true, result?.code || 'repair-failed');
          }
        }
      );
      repair.classList.add('is-repair');
      repair.dataset.healthAction = 'repair-sync-lock';
      repair.id = `toolHealthRepair-${clientId}`;
      repair.disabled = rescanState.pending;
    } else {
      const rescan = button('settings.tools.health.rescan', async () => {
        const requestId = state.clientRescans.begin(clientId);
        let succeeded = false;
        try {
          succeeded = await window.tokenMonitor.rescanClient(clientId) === true;
          if (succeeded) loadClientSources(clientId, { force: true });
        } catch (_) {
          succeeded = false;
        } finally {
          state.clientRescans.finish(clientId, requestId, succeeded, succeeded ? '' : 'rescan-failed');
        }
      });
      rescan.dataset.healthAction = 'rescan';
      rescan.id = `toolHealthRescan-${clientId}`;
      rescan.disabled = rescanState.pending;
    }
    actions.append(feedback);
  }
  // Only where something was actually found: the button opens the first existing
  // root, and offering it for a tool with none would open nothing.
  if (syncLockBlocked && typeof window.tokenMonitor?.revealClientSyncLock === 'function') {
    const revealLock = button('settings.tools.health.revealSyncLock', () => {
      void window.tokenMonitor.revealClientSyncLock(clientId);
    });
    revealLock.dataset.healthAction = 'reveal-sync-lock';
    revealLock.id = `toolHealthRevealLock-${clientId}`;
  } else if ((exactLocalClientSources(clientId) || []).some((source) => source.dir && source.exists)) {
    const reveal = button('settings.tools.health.reveal', () => { void window.tokenMonitor?.revealClientSource?.(clientId); });
    reveal.dataset.healthAction = 'reveal';
    reveal.id = `toolHealthReveal-${clientId}`;
  }
  return actions;
}

let antigravityAcpDisclosureOpen = false;

function antigravityAcpSourceGroup(sources) {
  const section = document.createElement('section');
  section.className = 'tool-health-group';
  const heading = document.createElement('h4');
  heading.className = 'tool-health-group-title';
  heading.textContent = t('settings.tools.health.autoDiscovery');
  const disclosure = document.createElement('details');
  disclosure.className = 'tool-health-auto-source';
  disclosure.open = antigravityAcpDisclosureOpen;
  const summary = document.createElement('summary');
  summary.textContent = 'Antigravity ACP';
  summary.addEventListener('click', (event) => {
    event.preventDefault();
    antigravityAcpDisclosureOpen = !disclosure.open;
    disclosure.open = antigravityAcpDisclosureOpen;
  });
  const paths = document.createElement('div');
  paths.className = 'tool-health-checks';
  for (const { dir, exists, pending } of sources) {
    const row = document.createElement('div');
    row.className = 'tool-health-check-row';
    const chip = document.createElement('code');
    chip.className = `tool-health-check${exists ? ' found' : pending ? ' pending' : ''}`;
    chip.textContent = friendlyPath(dir);
    chip.setAttribute('aria-label', dir);
    row.append(chip);
    paths.append(row);
  }
  disclosure.append(summary, paths);
  section.append(heading, disclosure);
  return section;
}

function clientHealthPanel(detail, clientId) {
  const inner = document.createElement('div');
  inner.className = 'accordion-animation-inner';
  // The padded, tinted box is a child rather than the animated element itself:
  // a collapsed accordion is a grid row sized to 0fr, and padding does not
  // compress — an inner with its own padding stays that many pixels tall and
  // pads every collapsed row in the list.
  const box = document.createElement('div');
  box.className = 'tool-health-inner';
  inner.append(box);
  const groups = document.createElement('div');
  groups.className = 'tool-health-groups';
  for (const group of detail.groups) {
    groups.append(clientHealthGroup(
      group,
      detail.notes.filter((note) => note.group === group.id),
      clientId
    ));
    if (group.id === 'source' && clientId === 'antigravity') {
      const sources = (localClientSources(clientId) || [])
        .filter(source => source.id === 't3-antigravity-acp' && source.dir);
      if (sources.length > 0) groups.append(antigravityAcpSourceGroup(sources));
    }
  }
  box.append(groups);
  for (const id of clientSourcesPanelIds(clientId)) {
    const actions = clientHealthActions(id, id === clientId && clientId !== 'qoder' ? detail : clientEditionHealthDetail(id));
    if (clientId === 'qoder') {
      for (const button of actions.querySelectorAll('button')) button.textContent += ` · ${id === 'qoder' ? t('settings.tools.qoder.global') : 'CN'}`;
    }
    box.append(actions);
  }
  return inner;
}

function localWslStatus() {
  return localDevice()?.wslStatus || null;
}

// WSL attribution panel: shows the WSL pipeline state + which tools were detected
// (markers) vs which returned tokens. Windows-only (the whole block hides off-Win).
function renderWslPanel() {
  if (!els.wslScanRow) return;
  const isWin = state.appInfo?.platform === 'win32';
  els.wslScanRow.classList.toggle('hidden', !isWin);
  if (!els.wslPanel) return;
  els.wslPanel.replaceChildren();
  const status = localWslStatus();
  if (!isWin || !status) return;

  const header = document.createElement('div');
  header.className = 'wsl-panel-header';
  const title = document.createElement('span');
  title.className = 'wsl-panel-title';
  title.textContent = t('settings.collection.wslPanel.title');
  // Tone classes are the existing ones: ok (green) / neutral (amber) / muted (grey).
  const tone = (status.state === 'active') ? 'ok'
    : (status.state === 'no-data' || status.state === 'not-running') ? 'neutral'
    : 'muted';
  const stateTag = document.createElement('span');
  stateTag.className = `tool-status-tag tool-status-tag-${tone}`;
  const stateKeyMap = { active: 'active', 'no-data': 'noData', 'not-running': 'notRunning', 'not-installed': 'notInstalled', disabled: 'disabled' };
  stateTag.textContent = t(`settings.collection.wslPanel.${stateKeyMap[status.state] || 'disabled'}`);
  header.append(title, stateTag);
  els.wslPanel.append(header);

  // Tool rows whenever detection found markers (active OR markers-but-no-tokens).
  if ((status.detected || []).length > 0) {
    const withData = new Set(status.withData || []);
    for (const id of status.detected) {
      const row = document.createElement('div');
      row.className = 'wsl-panel-row';
      const name = document.createElement('span');
      name.className = 'wsl-panel-name';
      name.textContent = (clientLabels[id] || id);
      const has = withData.has(id);
      const tag = document.createElement('span');
      tag.className = `tool-status-tag tool-status-tag-${has ? 'ok' : 'neutral'}`;
      tag.textContent = t(has ? 'settings.collection.wslPanel.hasData' : 'settings.collection.wslPanel.noDataTag');
      row.append(name, tag);
      els.wslPanel.append(row);
    }
  }

  if (wslStatusPresentationApi.shouldShowSqliteHelp(status)) {
    const help = document.createElement('p');
    help.className = 'settings-note wsl-panel-help';
    const message = document.createElement('span');
    message.textContent = t('settings.collection.wslPanel.sqliteHelp');
    const guide = document.createElement('button');
    guide.type = 'button';
    guide.className = 'inline-link';
    guide.textContent = t('settings.collection.wslPanel.setupGuide');
    guide.addEventListener('click', () => window.tokenMonitor.openExternal?.(TOKEN_MONITOR_WSL_SQLITE_GUIDE_URL));
    help.append(message, ' ', guide);
    els.wslPanel.append(help);
  }
}

function renderToolPreferences() {
  if (!els.clientDisplayList) return;
  // A stats update mid-drag would replace the rows under the pointer and kill
  // the gesture silently. Defer the repaint until the drop.
  return preserveSettingsPanelScroll(renderToolPreferencesNow);
}

// The filter query is transient UI state, not a setting: it lives in `state`
// and the field itself is static markup outside the list, so a stats tick can
// rebuild every row underneath it without touching what is being typed.
function toolPreferenceQuery() {
  return settingsListFilterApi.normalizeListQuery(state.toolSearchQuery);
}

// Every row is rendered on every pass and the non-matching ones are hidden,
// rather than the list rendering only what matches. That is not cosmetic: the
// limits rows adopt singleton live nodes (account panels, status pills) out of
// index.html by reparenting them, so a row that is simply not rendered leaves
// its adopted children inside the outgoing row and `previousRows` removal then
// detaches them from the document for good. Both lists follow the same rule so
// the invariant is one rule, not a per-list exception.
function toolPreferenceRows() {
  const clients = KNOWN_CLIENTS.filter(({ id }) => !state.settings?.nativeClients || state.settings.nativeClients.includes(id));
  const matches = settingsListFilterApi.filterListItems(clients, state.toolSearchQuery, ({ id, label }) => id === 'qoder' ? `Qoder Qoder CN qodercn ${t('settings.tools.qoder.global')}` : `${label} ${id}`);
  return { clients, matched: new Set(matches.map(({ id }) => id)) };
}

// Leads a tracked-tool or limit-provider row, always in the text colour. A
// plugin limit shows the mark its manifest declares, as it does on the Limits
// page. A tool without a mark keeps the same footprint with its initial, so
// names still line up.
function settingsListIcon(id, label, iconSet, extraClass = '') {
  const icon = document.createElement('span');
  icon.setAttribute('aria-hidden', 'true');
  const pluginModule = iconSet.has(id) ? null : pluginLimitMetadata(id);
  if (iconSet.has(id)) {
    icon.className = `settings-list-icon ink-icon row-icon-${id}${extraClass ? ` ${extraClass}` : ''}`;
  } else if (pluginModule?.presentation?.icon || pluginModule?.identityIcon) {
    icon.className = 'settings-list-icon settings-list-plugin-icon';
    const mark = window.TokenMonitorPluginViews.navigationIcon(document, pluginModule, 14);
    // The list sizes the slot (smaller in the collapsed group's chips).
    mark.style.width = '100%';
    mark.style.height = '100%';
    icon.append(mark);
  } else {
    icon.className = 'settings-list-icon settings-list-icon-fallback';
    icon.textContent = String(label || id).trim().charAt(0).toUpperCase();
  }
  return icon;
}

function settingsListRendered(list, rowSelector, rowCount, empty) {
  return list.querySelectorAll(rowSelector).length === rowCount
    && Boolean(list.querySelector(':scope > .settings-list-empty')) === empty;
}

// Enabled rows go straight into the list, in front of `before`, so the drag
// controller and keyboard order — which only look at the list's own rows —
// cover exactly the group that can be reordered. The rest wait in a collapsed
// group underneath. While a filter is on, or when one side is empty, headings
// would only add noise, so the rest are shown flat.
function renderSettingsListGroups(list, { id, enabledCount, disabled, filtering, iconSet, iconClass = '', labels, expandedKey }) {
  const rows = document.createElement('div');
  rows.className = 'settings-list-group-rows';
  if (!disabled.length) return { before: null, rows };
  const host = document.createElement('div');
  host.id = id;
  host.className = 'accordion-animated-container settings-list-group';
  const inner = document.createElement('div');
  inner.className = 'accordion-animation-inner';
  inner.append(rows);
  host.append(inner);
  if (filtering || !enabledCount) {
    list.append(host);
    return { before: host, rows };
  }
  const heading = document.createElement('p');
  heading.className = 'settings-list-group-label';
  heading.textContent = t(labels.enabled, { count: enabledCount });
  const toggle = document.createElement('button');
  toggle.type = 'button';
  toggle.id = `${id}Toggle`;
  toggle.className = 'settings-list-group-toggle';
  toggle.setAttribute('aria-controls', id);
  const title = document.createElement('span');
  title.className = 'settings-list-group-label';
  title.textContent = t(labels.disabled, { count: disabled.length });
  const icons = document.createElement('span');
  icons.className = 'settings-list-group-icons';
  icons.setAttribute('aria-hidden', 'true');
  for (const item of disabled.slice(0, 5)) {
    const chip = document.createElement('span');
    chip.className = 'settings-list-group-icon';
    chip.append(settingsListIcon(item.id, item.label, iconSet, iconClass));
    icons.append(chip);
  }
  const action = document.createElement('span');
  action.className = 'settings-list-group-action';
  const chevron = document.createElement('span');
  chevron.className = 'cursor-disclosure-icon';
  chevron.setAttribute('aria-hidden', 'true');
  toggle.append(title, icons, action, chevron);
  const apply = (expanded) => {
    state[expandedKey] = expanded;
    toggle.setAttribute('aria-expanded', String(expanded));
    toggle.classList.toggle('expanded', expanded);
    action.textContent = t(expanded ? 'settings.list.group.collapse' : 'settings.list.group.showAll');
    host.classList.toggle('hidden', !expanded);
    host.inert = !expanded;
  };
  apply(state[expandedKey] === true);
  toggle.addEventListener('click', () => apply(host.classList.contains('hidden')));
  list.append(heading, toggle, host);
  return { before: toggle, rows };
}

// Restores focus after a repaint. A switch just turned off lands in the
// collapsed, inert group, so focus goes to that group's toggle instead of
// falling back to the document.
function restoreSettingsListFocus(focusedId) {
  if (!focusedId || document.activeElement !== document.body) return;
  const target = document.getElementById(focusedId)
    || (focusedId.endsWith('-trigger') ? document.getElementById(focusedId.slice(0, -'-trigger'.length)) : null);
  const group = target?.closest('.settings-list-group');
  const toggle = group?.inert ? document.getElementById(`${group.id}Toggle`) : null;
  const control = target?.hidden && target.matches('.settings-reset-button')
    ? settingResetControl(target.closest('.settings-item'))
    : target;
  (toggle || control)?.focus({ preventScroll: true });
  // The toggle can sit below the fold of a long list. Reveal it after the
  // repaint's scroll preservation, by id since a later repaint may replace it,
  // and as an interaction so a pending restore does not scroll it away again.
  if (toggle && typeof requestAnimationFrame === 'function') {
    requestAnimationFrame(() => setTimeout(() => {
      const current = document.getElementById(toggle.id);
      if (!current || document.activeElement !== current) return;
      settingsScrollInteractionRevision += 1;
      current.scrollIntoView({ block: 'nearest' });
    }, 0));
  }
}

// Switching a row on or off moves it between the groups. The toggle records
// what it expects, and the repaint that shows it slides the rows into place
// instead of letting them jump.
function takeSettingsListMotion(kind, isEnabled) {
  const motion = state.settingsListMotion;
  if (motion?.kind !== kind || isEnabled(motion.id) !== motion.enabled) return false;
  state.settingsListMotion = null;
  return !prefersReducedMotion();
}

function settingsRowVisible(row) {
  return !row.classList.contains('is-filtered-out') && !row.closest('.accordion-animated-container.hidden');
}

function captureSettingsRowMotion(list, selector, key) {
  const base = list.getBoundingClientRect().top;
  const tops = new Map();
  for (const row of list.querySelectorAll(selector)) {
    if (!settingsRowVisible(row)) continue;
    tops.set(row.dataset[key], { top: row.getBoundingClientRect().top - base, grouped: Boolean(row.closest('.settings-list-group')) });
  }
  return tops;
}

function playSettingsRowMotion(list, selector, key, before) {
  if (!before) return;
  const base = list.getBoundingClientRect().top;
  const timing = { duration: 220, easing: 'cubic-bezier(0.22, 1, 0.36, 1)' };
  for (const row of list.querySelectorAll(selector)) {
    if (!settingsRowVisible(row)) continue;
    const from = before.get(row.dataset[key]);
    // A row crossing into the group would slide in from above its clipping
    // wrapper and stay hidden until it got there, so it fades in instead.
    const entering = !from || (!from.grouped && Boolean(row.closest('.settings-list-group')));
    const offset = entering ? 0 : from.top - (row.getBoundingClientRect().top - base);
    // `translate`, not `transform`: the drag controller owns the transform.
    if (entering) row.animate([{ opacity: 0 }, { opacity: 1 }], timing);
    else if (Math.abs(offset) > 0.5) row.animate([{ translate: `0 ${offset}px` }, { translate: '0 0' }], timing);
  }
}

// The tracked selection including writes still in flight, so a repaint during
// a toggle keeps each row in the group its switch shows.
function pendingTrackedClients() {
  return Object.assign({}, state.settings, ...pendingSettingsPatches).clients;
}

// Whether a tracked-tools row belongs to the tracked group. Qoder's single row
// counts when either edition is tracked.
function clientRowTracked(id) {
  const clients = pendingTrackedClients();
  if (id !== 'qoder') return String(clients || '').split(',').map(s => s.trim().toLowerCase()).includes(id);
  const tracking = qoderDisplayApi.trackingState(clients);
  return tracking.checked || tracking.mixed;
}

function renderSettingsListEmptyState(list) {
  const empty = document.createElement('p');
  empty.className = 'settings-note settings-list-empty';
  empty.textContent = t('settings.search.noMatches');
  list.append(empty);
}

function toolPreferenceRenderSignature(untrackedTags) {
  const clientStatus = localClientStatus();
  const health = localClientHealth();
  const device = localDevice();
  return JSON.stringify({
    settings: [
      // The rows group by the selection including in-flight writes, so a write
      // that fails and is dropped must invalidate them too.
      String(pendingTrackedClients() || '').split(',').map(s => s.trim().toLowerCase()).filter(Boolean).sort(),
      state.settings?.locale || state.settings?.language || '',
      state.settings?.currency || '',
      state.settings?.compactTokenUnits || '',
      state.settings?.codexDotsEnabled === true,
      state.settings?.codexDotsVisible !== false,
      JSON.stringify(state.settings?.customScanPaths || {})
    ],
    query: toolPreferenceQuery(),
    deviceId: device?.deviceId || '',
    clientStatus,
    untrackedTags,
    healthRows: KNOWN_CLIENTS.map(({ id }) => [
      id,
      health?.clients?.[id]?.overall || '',
      Boolean(health?.clients?.[id])
    ])
  });
}

function renderToolPreferencesNow() {
  const { clients, matched } = toolPreferenceRows();
  const untrackedClients = clients.filter(({ id }) => !clientRowTracked(id));
  const localUsage = clientHealthPresentationApi.clientIdsWithUsage([localDevice()]);
  loadUntrackedClientsWithData(localUsage);
  const detectedSources = new Set(state.untrackedWithData || []);
  const untrackedTags = Object.fromEntries(untrackedClients.map(({ id }) => {
    const members = clientSourcesPanelIds(id);
    if (members.some(member => localUsage.has(member))) {
      return [id, { key: 'settings.tools.status.hasData', tone: 'neutral' }];
    }
    if (members.some(member => detectedSources.has(member))) {
      return [id, { key: 'settings.tools.status.detected', tone: 'muted' }];
    }
    return [id, null];
  }));
  const renderSignature = toolPreferenceRenderSignature(untrackedTags);
  const detailSignature = JSON.stringify([
    localClientHealth(),
    localDevice(),
    state.settings?.currencyRatesEffective || null,
    // The open panel's actions read the saved selection, which can land after
    // the rows already repainted from the pending one.
    state.settings?.clients || ''
  ]);
  const sourceSignature = clientSourcesPanelKey(state.clientHealthExpanded);
  // Every client keeps a row; a query with no match adds the no-matches note on
  // top of them, so the short-circuit compares against what this query is
  // expected to have produced.
  if (
    state.toolPreferenceRenderSignature
    && state.toolPreferenceRenderSignature === renderSignature
    && settingsListRendered(els.clientDisplayList, '.tool-preference-row[data-client]', clients.length, !matched.size)
  ) {
    if (state.toolPreferenceDetailSignature !== detailSignature) {
      state.toolPreferenceDetailSignature = detailSignature;
      if (state.toolPreferenceSourceSignature !== sourceSignature) {
        state.toolPreferenceSourceSignature = sourceSignature;
        loadClientSources(state.clientHealthExpanded);
        refillOpenClientHealthPanel();
      } else {
        refillOpenClientHealthPanel();
      }
    }
    return;
  }
  state.toolPreferenceRenderSignature = renderSignature;
  state.toolPreferenceDetailSignature = detailSignature;
  state.toolPreferenceSourceSignature = sourceSignature;
  const previousChildren = Array.from(els.clientDisplayList.children);
  const focusedId = document.activeElement?.id || '';
  // One selection for the whole repaint, including writes still in flight:
  // grouping, switches and the attention check must agree with the signature.
  const enabled = new Set(String(pendingTrackedClients() || '').split(',').map(s => s.trim().toLowerCase()).filter(Boolean));
  const clientStatus = localClientStatus();
  const health = localClientHealth();
  const filtering = Boolean(toolPreferenceQuery());
  const qoderTrackingState = qoderDisplayApi.trackingState(pendingTrackedClients());
  const isTracked = clientRowTracked;
  const motion = takeSettingsListMotion('client', isTracked)
    ? captureSettingsRowMotion(els.clientDisplayList, '.tool-preference-row[data-client]', 'client')
    : null;
  const groups = renderSettingsListGroups(els.clientDisplayList, {
    id: 'clientDisplayUntrackedGroup',
    enabledCount: clients.length - untrackedClients.length,
    disabled: untrackedClients,
    filtering,
    iconSet: clientsWithIcon,
    labels: { enabled: 'settings.tools.group.tracked', disabled: 'settings.tools.group.untracked' },
    expandedKey: 'clientDisplayUntrackedExpanded'
  });
  for (const { id, label } of clients) {
    const qoderTracking = id === 'qoder' ? qoderTrackingState : null;
    const tracked = isTracked(id);
    const row = document.createElement('div');
    row.className = 'tool-preference-row';
    row.dataset.client = id;
    row.classList.toggle('is-untracked', !tracked);
    row.classList.toggle('is-filtered-out', !matched.has(id));
    const labelGroup = document.createElement('span');
    labelGroup.className = 'tool-preference-label';
    const name = document.createElement('span');
    name.className = 'tool-preference-name';
    name.textContent = label;
    labelGroup.append(settingsListIcon(id, label, clientsWithIcon), name);
    let tagInfo = untrackedTags[id] || null;
    if (tracked) {
      // A tracked client with no reported status yet (first collect still running)
      // reads as "waiting for data" rather than a bare blank.
      //
      // `attention` overrides it. The legacy status is derived from usage, so a
      // client whose sync broke this morning still counts yesterday's tokens and
      // would keep reporting "Tracking" — leaving the one state this whole
      // feature exists to surface invisible until the row is expanded.
      const needsAttention = id === 'qoder'
        ? qoderDisplayApi.IDS.some(member => enabled.has(member) && health?.clients?.[member]?.overall === 'attention')
        : health?.clients?.[id]?.overall === 'attention';
      tagInfo = needsAttention
        ? { key: 'settings.tools.status.attention', tone: 'warn' }
        : id === 'qoder'
          ? { key: qoderTracking.mixed ? 'settings.tools.qoder.partial' : 'settings.tools.qoder.all', tone: 'ok' }
          : clientStatusPresentationApi.clientStatusTag(id, clientStatus[id] || 'waiting');
    }
    let statusTag = null;
    if (tagInfo) {
      statusTag = document.createElement('span');
      statusTag.className = `tool-status-tag tool-status-tag-${tagInfo.tone}`;
      // A healthy client is a dot: the group heading already says it is
      // tracked. Every other state keeps its words.
      if (tagInfo.tone === 'ok' && tagInfo.key !== 'settings.tools.qoder.partial') {
        statusTag.classList.add('is-dot');
        statusTag.setAttribute('role', 'img');
        statusTag.setAttribute('aria-label', t(tagInfo.key));
      } else {
        statusTag.textContent = t(tagInfo.key);
      }
    }
    const track = document.createElement('label');
    track.className = 'tool-preference-toggle';
    const trackInput = document.createElement('input');
    trackInput.type = 'checkbox';
    trackInput.className = 'settings-switch';
    trackInput.id = id === 'qoder' ? 'toolTrackGroup-qoder' : `toolTrackEnabled-${id}`;
    trackInput.dataset.client = id;
    trackInput.dataset.preference = id === 'qoder' ? 'track-group' : 'track';
    trackInput.checked = id === 'qoder' ? qoderTracking.checked : tracked;
    trackInput.indeterminate = id === 'qoder' && qoderTracking.mixed;
    trackInput.setAttribute('aria-label', t('settings.tools.trackClient', { name: label }));
    trackInput.addEventListener('change', () => { state.settingsListMotion = { kind: 'client', id, enabled: trackInput.checked }; });
    trackInput.addEventListener('change', id === 'qoder' ? () => onQoderTrackingToggle(trackInput.checked) : onToolTrackingToggle);
    track.append(trackInput);
    const actions = document.createElement('div');
    actions.className = 'tool-preference-actions';
    if (statusTag) actions.append(statusTag);
    actions.append(track);
    // Same lead column as the limits list: the chevron, or an empty slot, keeps
    // every icon and name aligned.
    const disclosure = document.createElement('span');
    disclosure.className = 'tool-preference-chevron';
    disclosure.setAttribute('aria-hidden', 'true');
    // Tracked tools use the health snapshot; untracked tools get an on-demand
    // source view so every row keeps the same disclosure affordance.
    const detail = clientHealthDetailFor(id);
    let main;
    if (detail) {
      const expanded = state.clientHealthExpanded === id;
      row.classList.toggle('expanded', expanded);
      main = document.createElement('button');
      main.type = 'button';
      main.id = `toolHealthDisclosure-${id}`;
      main.className = 'tool-preference-main';
      main.setAttribute('aria-label', t('settings.tools.health.open', { name: label }));
      main.setAttribute('aria-expanded', String(expanded));
      const disclosureIcon = document.createElement('span');
      disclosureIcon.className = 'cursor-disclosure-icon';
      disclosure.append(disclosureIcon);
      const panel = document.createElement('div');
      panel.id = `toolHealthPanel-${id}`;
      panel.className = `accordion-animated-container${expanded ? '' : ' hidden'}`;
      main.setAttribute('aria-controls', panel.id);
      if (expanded) {
        loadClientSources(id);
        panel.append(clientHealthPanel(clientHealthDetailFor(id) || detail, id));
      }
      main.addEventListener('click', () => {
        const open = state.clientHealthExpanded !== id;
        setClientHealthExpanded(open ? id : '', { refreshPlaceholder: open });
      });
      row.classList.add('has-health');
      main.append(disclosure, labelGroup);
      row.append(main, actions, panel);
    } else {
      main = document.createElement('div');
      main.className = 'tool-preference-main';
      main.append(disclosure, labelGroup);
      row.append(main, actions);
    }
    if (tracked) els.clientDisplayList.insertBefore(row, groups.before);
    else groups.rows.append(row);
  }
  if (!matched.size) renderSettingsListEmptyState(els.clientDisplayList);
  // Appended first and only then swapped out: replacing the list wholesale
  // would destroy the row under the pointer on every stats tick.
  for (const child of previousChildren) child.remove();
  restoreSettingsListFocus(focusedId);
  playSettingsRowMotion(els.clientDisplayList, '.tool-preference-row[data-client]', 'client', motion);
}

function connectLimitProviderCheckboxName(checkbox, nameNode, providerId) {
  const nameId = `limitProviderName-${providerId}`;
  nameNode.id = nameId;
  checkbox.setAttribute('aria-labelledby', nameId);
}

function moveLimitProviderLiveNode(parent, node, before = null) {
  if (!parent || !node || node.parentElement === parent) return;
  parent.moveBefore(node, before);
}

// Account management leads each provider. Move live nodes so keyboard order,
// focused edits and provider listeners follow the same order as the layout.
function prioritizeLimitProviderAccounts(group) {
  const details = group?.querySelector('.cursor-settings-details');
  const body = details?.querySelector(':scope > .cursor-settings-details-inner') || details;
  let accounts = body?.querySelector('.slot-panel, .managed-account-list, .opencode-profile-list');
  if (!accounts) return;
  while (accounts.parentElement !== body) accounts = accounts.parentElement;
  if (accounts !== body.firstElementChild) body.moveBefore(accounts, body.firstElementChild);
}

function limitProviderQuery() {
  return settingsListFilterApi.normalizeListQuery(state.limitProviderSearchQuery);
}

function limitProviderRows() {
  const providers = limitProviderOrderApi.orderedLimitProviders(desktopLimitProviders(), state.settings?.limitProviderOrder)
    .filter(({ id }) => !state.settings?.nativeLimitProviders || state.settings.nativeLimitProviders.includes(id));
  // `settingsLabel` first because that is what the row actually shows: without
  // it, searching a provider by the name printed in front of you hides it.
  const matches = settingsListFilterApi.filterListItems(
    providers,
    state.limitProviderSearchQuery,
    ({ id, label, settingsLabel }) => `${settingsLabel || label} ${label} ${id}`
  );
  return { providers, matched: new Set(matches.map(({ id }) => id)) };
}

function renderLimitProviderCheckboxes() {
  if (!els.limitProviderCheckboxes || window.tokenMonitor.openAccounts) return;
  // A stats update mid-drag would replace the rows under the pointer and kill
  // the gesture silently. Defer the repaint until the drop.
  if (limitProviderRowDrag.deferRender()) return;
  return preserveSettingsPanelScroll(renderLimitProviderCheckboxesNow);
}

const MAX_LIMIT_READING_DEVICE_ICONS = 3;

function disabledLimitReadingDevices(providers) {
  const localId = state.settings?.deviceId || '';
  // Device rows retain both origins even when the aggregate picks one account reading.
  const devices = state.stats?.devices || [];
  const aggregate = state.stats?.limits?.providers || [];
  const localProviders = [
    ...(localId ? localDeviceLimitsProviders() ?? aggregate.filter(row => row.sourceDeviceId === localId) : []),
    ...(state.pluginCatalog?.limits?.providers || [])
  ];
  const byProvider = limitProviderPresentationApi.providerReadingDeviceIds(
    localProviders,
    devices,
    aggregate,
    localId
  );
  const deviceById = new Map(devices.filter(device => device?.deviceId).map(device => [device.deviceId, device]));
  const local = localDevice() || { deviceId: localId, deviceKind: 'desktop' };
  const describe = (id) => {
    const isLocal = !localId || id === localId || id === '__local__';
    const device = isLocal ? local : (deviceById.get(id) || { deviceId: id });
    return {
      deviceId: isLocal ? (localId || '__local__') : id,
      local: isLocal,
      kind: deviceIconsApi.deviceIconKind(state.settings, device),
      name: isLocal ? t('settings.sync.panel.thisDevice') : deviceBreakdownApi.deviceLabel(device)
    };
  };
  return Object.fromEntries(providers.map(({ id }) => {
    const list = (byProvider.get(id) || []).map(describe).sort((a, b) => {
      if (a.local !== b.local) return a.local ? -1 : 1;
      return a.name.localeCompare(b.name) || a.deviceId.localeCompare(b.deviceId);
    });
    return [id, list];
  }));
}

function renderLimitProviderCheckboxesNow() {
  renderAccountSlotPanels();
  refreshAccountSlotPanels();
  for (const [id, panel] of automaticAccountPanels) panel.controller.update(strictLocalProviderStatuses(id));
  const { providers, matched } = limitProviderRows();
  const enabled = enabledLimitProviderSet();
  const disabledProviders = providers.filter(({ id }) => !enabled.has(id));
  const readingDevicesByProvider = disabledLimitReadingDevices(disabledProviders);
  const renderSignature = limitProviderSettingsRenderSignature(readingDevicesByProvider);
  // Same reasoning as the tracked-tools list: every provider keeps a row, and no
  // matches leaves the no-matches note on top of them.
  if (
    state.limitProviderRenderSignature === renderSignature
    && settingsListRendered(els.limitProviderCheckboxes, '.limit-provider-row[data-provider]', providers.length, !matched.size)
  ) {
    return;
  }
  const previousChildren = Array.from(els.limitProviderCheckboxes.children);
  const previousRows = Array.from(els.limitProviderCheckboxes.querySelectorAll('.limit-provider-row[data-provider]'));
  const previousAntigravityConnection = els.limitProviderCheckboxes.querySelector(
    '.limit-provider-row[data-provider="antigravity"] .limit-provider-connection-sources'
  );
  const focusedId = document.activeElement?.id || '';
  const reusableSettingInputs = new Map();
  for (const row of previousRows) {
    const providerId = row.dataset?.provider || '';
    const checkboxSettings = LIMIT_PROVIDER_SETTINGS[providerId] || [];
    const inputs = row.querySelectorAll?.(
      ':scope > .accordion-animated-container .limit-provider-settings-list > .settings-item > input[type="checkbox"]'
    ) || [];
    checkboxSettings.forEach((setting, index) => {
      const input = inputs[index];
      if (input) reusableSettingInputs.set(`${providerId}:${setting.key}`, input);
    });
    for (const input of row.querySelectorAll?.('.limit-provider-usage-items-list input[data-item-id]') || []) {
      reusableSettingInputs.set(`${providerId}:item:${input.dataset.itemId}`, input);
    }
  }
  const filtering = Boolean(limitProviderQuery());
  const motion = takeSettingsListMotion('provider', id => enabled.has(id))
    ? captureSettingsRowMotion(els.limitProviderCheckboxes, '.limit-provider-row[data-provider]', 'provider')
    : null;
  const groups = renderSettingsListGroups(els.limitProviderCheckboxes, {
    id: 'limitProviderDisabledGroup',
    enabledCount: providers.length - disabledProviders.length,
    disabled: disabledProviders.map(({ id, label, settingsLabel }) => ({ id, label: settingsLabel || label })),
    filtering,
    iconSet: limitMarksWithIcon,
    iconClass: 'limit-icon',
    labels: { enabled: 'settings.limits.group.enabled', disabled: 'settings.limits.group.disabled' },
    expandedKey: 'limitProviderDisabledExpanded'
  });
  const localId = state.settings?.deviceId;
  const remoteProviders = new Set((state.stats?.limits?.providers || [])
    .filter(row => row.accountKey && row.sourceDeviceId && row.sourceDeviceId !== localId).map(row => row.provider));
  const records = enabled.size ? desktopLimitRecords() : [];
  for (const { id, label, settingsLabel } of providers) {
    const isEnabled = enabled.has(id);
    const provider = isEnabled
      ? (limitProviderPresentationApi.limitProviderSettingsRecord(records, id)
        || { provider: id, ...(state.stats ? { status: missingLimitProviderStatus() } : {}), windows: [] })
      : { provider: id, status: 'disabled', windows: [] };
    const row = document.createElement('div');
    row.className = `limit-provider-row${isEnabled ? '' : ' is-disabled'}${matched.has(id) ? '' : ' is-filtered-out'}`;
    row.dataset.provider = id;
    const wrap = document.createElement('label');
    wrap.className = 'limit-provider-toggle';
    const cb = document.createElement('input');
    cb.type = 'checkbox';
    cb.className = 'settings-switch';
    cb.id = `limitProviderEnabled-${id}`;
    cb.dataset.provider = id;
    cb.checked = isEnabled;
    cb.addEventListener('change', () => { state.settingsListMotion = { kind: 'provider', id, enabled: cb.checked }; });
    cb.addEventListener('change', onLimitProviderToggle);
    // The drag handle is gone, so the switch carries the keyboard reorder
    // shortcuts. A checkbox has no native arrow-key behaviour, so the existing
    // key bindings transfer unchanged. Only the enabled group is ordered.
    // Off while filtering, for the reason given on the tracked-tools list.
    if (!filtering && isEnabled) {
      cb.setAttribute('aria-keyshortcuts', 'ArrowUp ArrowDown Home End');
      cb.addEventListener('keydown', (event) => onPreferenceOrderKeydown(event, 'provider', id));
    }
    const copy = document.createElement('span');
    copy.className = 'limit-provider-copy';
    const nameLine = document.createElement('span');
    nameLine.className = 'limit-provider-name-line';
    const text = document.createElement('span');
    text.className = 'limit-provider-name';
    text.textContent = settingsLabel || label;
    connectLimitProviderCheckboxName(cb, text, id);
    nameLine.append(settingsListIcon(id, settingsLabel || label, limitMarksWithIcon, 'limit-icon'), text);
    // Status reads on the right, beside the switch: a dot when healthy, then
    // whatever summary the provider owns.
    const actions = document.createElement('span');
    actions.className = 'limit-provider-actions';
    const provenance = limitProviderProvenance(provider);
    const sources = limitProviderPresentationApi.connectionSources(id, state.settings?.limitConnectionSources || []);
    // TokenMeter owns credential entry. The renderer still controls ordering, visibility and usage items.
    const accountGroup = state.settings?.nativeLimitProviders ? null : limitProviderAccountGroup(id);
    const pluginModule = state.pluginCatalog?.limits?.modules?.find(module => module.id === id);
    const tagInfos = pluginModule
      ? limitProviderPresentationApi.limitProviderSettingsTags(provider, provenance).filter(tag => tag.kind !== 'capability')
      : limitProviderPresentationApi.limitProviderSettingsTags(provider, provenance).filter(tag => tag.kind === 'status');
    if (pluginModule) tagInfos.push(...limitProviderPresentationApi.pluginLimitCapabilityTags(pluginModule).filter(tag => tag.kind === 'custom'));
    const detected = provider.status === 'ok' && !provider.stale;
    if (detected) {
      const statusTag = limitProviderPresentationApi.limitProviderStatusLabel(provider);
      const dot = document.createElement('span');
      dot.className = 'limit-provider-status-dot';
      dot.setAttribute('aria-label', translatedLimitProviderTag(statusTag));
      dot.setAttribute('role', 'img');
      actions.append(dot);
    }
    for (const tagInfo of tagInfos) {
      if ((pluginModule || detected || !isEnabled) && tagInfo.kind === 'status') continue;
      // Account groups own their configuration summary on the right. Avoid
      // repeating "Not set up" beside the same account state, as with Codex.
      if (accountGroup && provider.status === 'notConfigured' && tagInfo.kind === 'status') continue;
      const tag = document.createElement('span');
      tag.className = `limit-provider-tag limit-provider-tag-${tagInfo.kind}`;
      if (tagInfo.tone) tag.classList.add(`limit-provider-tag-${tagInfo.tone}`);
      tag.textContent = tagInfo.kind === 'custom' ? tagInfo.label : translatedLimitProviderTag(tagInfo);
      actions.append(tag);
    }
    // One status phrase beside the switch: a state that needs action speaks for
    // the row, and the account summary waits in the expanded options.
    row.classList.toggle('has-status-tag', Boolean(actions.querySelector('.limit-provider-tag-status')));
    copy.append(nameLine);
    wrap.append(cb);
    const readingDevices = !isEnabled ? (readingDevicesByProvider[id] || []) : [];
    let readingIndicator = null;
    if (readingDevices.length) {
      readingIndicator = document.createElement('span');
      readingIndicator.id = `limitProviderReadingDevices-${id}`;
      readingIndicator.className = 'limit-provider-reading-devices';
      for (const device of readingDevices.slice(0, MAX_LIMIT_READING_DEVICE_ICONS)) {
        readingIndicator.append(deviceIconsApi.deviceIconNode(document, device.kind));
      }
      if (readingDevices.length > MAX_LIMIT_READING_DEVICE_ICONS) {
        const overflow = document.createElement('span');
        overflow.className = 'limit-provider-reading-overflow';
        overflow.setAttribute('aria-hidden', 'true');
        overflow.textContent = `+${readingDevices.length - MAX_LIMIT_READING_DEVICE_ICONS}`;
        readingIndicator.append(overflow);
      }
      limitWindowsView.setDetailTooltip(readingIndicator, [
        { full: t('settings.limits.readingsFrom'), caption: true },
        ...readingDevices.map(device => ({ full: device.name }))
      ], { centered: true });
    }
    const accountStatus = state.settings?.nativeLimitProviders ? null : limitProviderAccountStatus(id);
    if (accountStatus) {
      accountStatus.classList.toggle('hidden', !isEnabled);
      // Provider-owned login summaries describe this device. Keep a local
      // failure visible even if a different device can still supply quota.
      if (localId && LIMIT_PROVIDER_ACCOUNT_NODES[id]?.localSummary && remoteProviders.has(id)) {
        const scope = t('settings.sync.panel.thisDevice');
        accountStatus.dataset.localScope = scope;
        accountStatus.setAttribute('aria-description', scope);
      } else if (accountStatus.dataset?.localScope) {
        delete accountStatus.dataset.localScope;
        accountStatus.removeAttribute('aria-description');
      }
    }
    if (pluginModule) {
      const reading = limitProviderPresentationApi.limitProviderSettingsRecord(state.pluginCatalog?.limits?.providers, id);
      const summary = limitProviderPresentationApi.pluginLimitSettingsStatus(pluginModule, reading, isEnabled);
      if (summary) {
        const pill = document.createElement('span');
        pill.className = 'cursor-status-pill plugin-limit-status';
        pill.setAttribute('role', 'status');
        pill.textContent = translatedLimitProviderTag(summary);
        if (summary.detailKey) pill.setAttribute('aria-description', t(summary.detailKey));
        actions.append(pill);
      }
    }
    // Multi-account providers use this space for their account summary. Their
    // automatic collection support stays with the capability tags on the left.
    if (isEnabled && !accountGroup && sources.some(source => ['cli', 'desktop', 'oauth', 'file'].includes(source.kind))) {
      const mode = document.createElement('span');
      mode.className = 'cursor-status-pill limit-provider-mode-pill';
      mode.textContent = t('settings.limits.connection.autoDetect');
      actions.append(mode);
    }
    const settings = state.settings?.nativeLimitProviders ? null : LIMIT_PROVIDER_SETTINGS[id];
    const usageItems = isEnabled ? limitProviderUsageItemRows(id) : [];
    const hasOptions = Boolean(pluginModule?.credentials || pluginModule?.settingsView || accountGroup || settings || sources.length || usageItems.length);
    let optionsContainer = null;
    let optionsInner = null;
    let connection = null;
    let main = null;
    // A fixed lead column, empty when there is nothing to expand, keeps every
    // icon and name on the same line.
    const disclosure = document.createElement('span');
    disclosure.className = 'limit-provider-chevron';
    disclosure.setAttribute('aria-hidden', 'true');
    if (hasOptions) {
      const expanded = state.limitProviderSettingsExpanded === id;
      row.classList.toggle('expanded', expanded);
      main = document.createElement('button');
      main.type = 'button';
      main.id = `limitProviderDisclosure-${id}`;
      main.className = 'limit-provider-main';
      main.setAttribute('aria-description', t('settings.limits.providerOptions', { provider: settingsLabel || label }));
      main.setAttribute('aria-expanded', String(expanded));
      const disclosureIcon = document.createElement('span');
      disclosureIcon.className = 'cursor-disclosure-icon';
      disclosure.append(disclosureIcon);
      optionsContainer = document.createElement('div');
      optionsContainer.id = `limitProviderOptions-${id}`;
      optionsContainer.className = `accordion-animated-container${expanded ? '' : ' hidden'}`;
      optionsContainer.inert = !expanded;
      main.setAttribute('aria-controls', optionsContainer.id);
      optionsInner = document.createElement('div');
      optionsInner.className = 'accordion-animation-inner limit-provider-options-inner';
      if (accountGroup) {
        accountGroup.classList.add('limit-provider-account-group');
      }
      if (sources.length) connection = limitProviderConnectionDetail(
        id, sources, isEnabled ? strictLocalProviderStatuses(id) : [],
        id === 'antigravity' ? previousAntigravityConnection : null
      );
      if (connection && !connection.isConnected) optionsInner.append(connection);
      optionsContainer.append(optionsInner);
      const toggleOptions = () => {
        const opening = state.limitProviderSettingsExpanded !== id;
        const accountToggle = accountGroup?.querySelector(':scope > .settings-group-header');
        const accountOpen = accountToggle?.getAttribute('aria-expanded') === 'true';
        if (accountToggle && accountOpen !== opening) accountToggle.click();
        else setLimitProviderSettingsExpanded(opening ? id : '');
      };
      main.addEventListener('click', toggleOptions);
    }
    if (!main) {
      main = document.createElement('span');
      main.className = 'limit-provider-main';
    }
    main.append(disclosure, copy, actions);
    row.classList.toggle('has-reading-devices', Boolean(readingIndicator));
    if (readingIndicator) row.append(main, readingIndicator, wrap);
    else row.append(main, wrap);
    // Reordering is suppressed while a filter is on: the drop commits the order
    // it reads off the list, and a filtered list is only part of it. Disabled
    // providers wait in their own group and have no order to change.
    if (!filtering && isEnabled) row.addEventListener('pointerdown', (event) => limitProviderRowDrag.startRowDrag(event, id));
    // Kept inside the row rather than as a sibling: reordering moves only
    // `.limit-provider-row` nodes, so a sibling panel would be stranded when the
    // list is dragged.
    if (optionsContainer) row.append(optionsContainer);
    if (isEnabled) els.limitProviderCheckboxes.insertBefore(row, groups.before);
    else groups.rows.append(row);
    // `moveBefore()` preserves focus and edit state while reparenting. Its
    // destination must already be connected, so the row is mounted first.
    if (connection?.isConnected) moveLimitProviderLiveNode(optionsInner, connection);
    moveLimitProviderLiveNode(actions, accountStatus);
    moveLimitProviderLiveNode(optionsInner, accountGroup);
    prioritizeLimitProviderAccounts(accountGroup);
    if (!pluginModule && !accountGroup && !limitAccountForm(id)
      && sources.some(source => ['cli', 'desktop', 'oauth', 'file'].includes(source.kind))) {
      let automatic = automaticAccountPanels.get(id);
      if (!automatic) {
        const container = document.createElement('div');
        const controller = window.TokenMonitorAutomaticAccountList.create({
          document, provider: id, label, container, t, bridge: window.tokenMonitor, sources,
          getContext: () => limitAccountContext(id),
          preserveScroll: preserveSettingsPanelScroll
        });
        automatic = { container, controller };
        automaticAccountPanels.set(id, automatic);
      }
      if (automatic.container.isConnected) moveLimitProviderLiveNode(optionsInner, automatic.container);
      else optionsInner.append(automatic.container);
      automatic.controller.update(strictLocalProviderStatuses(id));
    }
    if (usageItems.length) optionsInner?.append(limitProviderUsageItemsList(id, usageItems, reusableSettingInputs));
    const settingsList = settings ? limitProviderSettingsList(id, settings, reusableSettingInputs) : null;
    if (settingsList) optionsInner.append(settingsList);
    if (pluginModule) {
      const authorSettings = pluginLimitSettings?.node(pluginModule);
      if (authorSettings?.isConnected) moveLimitProviderLiveNode(optionsInner, authorSettings);
      else if (authorSettings) optionsInner?.append(authorSettings);
    }
  }
  if (!matched.size) renderSettingsListEmptyState(els.limitProviderCheckboxes);
  for (const child of previousChildren) child.remove();
  restoreSettingsListFocus(focusedId);
  playSettingsRowMotion(els.limitProviderCheckboxes, '.limit-provider-row[data-provider]', 'provider', motion);
  state.limitProviderRenderSignature = renderSignature;
  pluginLimitSettings?.reconcile();
}

// Every account form saves through limits:saveCredential, which checks the
// draft, probes it in main and stores it unless the provider rejected it. The
// panel only turns the answer into its message line and the pending pill;
// generated and hand-built panels share this, including which messages they
// may override (`messages.required` / `rejected` / `invalidFormat`).

async function saveAccountCredential(id, values, { messages = {}, failedKey, clearInput = () => {} } = {}) {
  if (id === 'claude') legacyAccountOwners.claude.editor.revision += 1;
  const provider = LIMIT_PROVIDERS.find((entry) => entry.id === id);
  const name = provider?.settingsLabel || provider?.label || id;
  setAccountPanelMessage(id, null);
  renderExternalProviderStatus(id);
  let result;
  try {
    result = await commitAccountCredential(() => id === 'claude' && values.claudeWebAccountId
      ? legacyAccountOwners.claude.claudeAccountActions.run('claude', null, () => window.tokenMonitor.claude.saveWebAccount(values))
      : window.tokenMonitor.limits.saveCredential(id, values));
  } catch (error) {
    setAccountPanelMessage(id, { key: failedKey, params: { message: error.message } });
    renderExternalProviderStatus(id);
    return result;
  }
  if (id === 'claude' && values.claudeWebAccountId && result === undefined) return result;
  if (result?.verdict === 'superseded') return result;
  if (id === 'claude') legacyAccountOwners.claude.editor.revision += 1;
  if (id === 'claude' && result?.saved) clearInput();
  if (id === 'claude' && result?.choices) renderClaudeOrganizationChoices(result.choices, result.settings?.claudeWebOrganizationId || values.claudeWebOrganizationId);
  if (id === 'claude' && result?.verdict === 'selectionRequired') {
    setAccountPanelMessage(id, { key: 'settings.claude.organizationRequired', tone: 'notice' });
    renderExternalProviderStatus(id);
    return result;
  }
  if (!result?.saved) {
    if (id === 'claude' && result?.errorCode === 'credentialStorageUnavailable') {
      setAccountPanelMessage(id, { key: failedKey, params: { message: t('settings.common.error') } });
      renderExternalProviderStatus(id);
      return result;
    }
    const rejection = {
      required: { key: messages.required || 'settings.common.credentialRequired' },
      invalidFormat: { key: messages.invalidFormat || 'settings.common.credentialInvalidFormat' }
    }[result?.status] || { key: messages.rejected || 'settings.common.credentialRejected', params: { provider: name } };
    setAccountPanelMessage(id, rejection);
    renderExternalProviderStatus(id);
    return result;
  }
  if (id !== 'claude') clearInput();
  // Marked only once the credential is stored: marking drops the provider's
  // current record, and a rejected key must leave the linked status on screen.
  markExternalProviderCheckPending(id, result.checkedSince);
  if (result.verdict === 'indeterminate') {
    const throttled = result.status === 'rateLimited' || result.status === 'sourceRateLimited';
    setAccountPanelMessage(id, {
      key: throttled ? 'settings.common.credentialSavedRateLimited' : 'settings.common.credentialSavedUnconfirmed',
      params: { provider: name },
      tone: 'notice',
      untilChecked: true
    });
  }
  renderExternalProviderStatus(id);
  await refreshStats();
  setExternalAccountExpanded(id, !externalProviderAccountLinked(id));
  renderExternalProviderStatus(id);
  return result;
}

// A quota row's own refresh. The result says whether anything new is coming,
// so the row can tell the user when it is not.
async function refreshLimitAccount(provider) {
  let result;
  try {
    result = await window.tokenMonitor.limits.refresh(provider.provider, {
      accountKey: provider.accountKey,
      accountEmail: provider.accountEmail,
      accountName: provider.accountName,
      accountLabel: provider.accountLabel,
      sourceDetail: provider.sourceDetail,
      region: provider.region
    });
  } catch (_) {
    result = { ok: false, reason: 'failed' };
  }
  await refreshStats();
  return result;
}

async function clearAccountCredential(id) {
  if (id === 'claude') legacyAccountOwners.claude.editor.revision += 1;
  setAccountPanelMessage(id, null);
  await commitAccountCredential(() => window.tokenMonitor.limits.clearCredential(id));
  if (id === 'claude') {
    legacyAccountOwners.claude.editor.revision += 1;
    renderClaudeOrganizationChoices([]);
  }
  clearExternalProviderCheckPending(id);
  clearExternalProviderPendingStatus(id);
  renderExternalProviderStatus(id);
  await refreshStats();
}

async function commitAccountCredential(request) {
  const settingsPushRevision = state.settingsPushRevision;
  const result = await request();
  if (result?.settings) applyPersistedSettings(result.settings, settingsPushRevision);
  return result;
}

function limitAccountForm(providerId) {
  return state.settings?.limitAccountForms?.find((form) => form.id === providerId);
}

function renderClaudeOrganizationChoices(...args) { return legacyAccountOwners.claude.renderClaudeOrganizationChoices(...args); }

// A select beside a credential (region, site, console) saves as soon as it
// changes. `clears` names what the change invalidates: an Alibaba cookie
// belongs to the console it was copied from and cannot authenticate the other
// one, so switching drops it instead of leaving a key that can only fail.
async function saveAccountFormSetting({ id }, field, value) {
  if (id === 'claude' && field.key === 'claudeWebOrganizationId') {
    if (legacyAccountOwners.claude.editor.accountId !== 'legacy') return;
    if (!value || !state.settings?.claudeWebCookieConfigured || document.getElementById('claudeWebCookieInput')?.value) return;
    legacyAccountOwners.claude.editor.revision += 1;
    await saveSettings({ claudeWebOrganizationId: value });
    setAccountPanelMessage('claude', null);
    await refreshStats({ force: true });
    return;
  }
  if (!field.saveOnChange) return;
  const cleared = Object.fromEntries((field.clears || []).map((key) => [key, '']));
  await saveSettings({ [field.key]: value, ...cleared });
  if (!field.clears?.length) return;
  clearExternalProviderCheckPending(id);
  clearExternalProviderPendingStatus(id);
  renderExternalProviderStatus(id);
  await refreshStats({ force: true });
}

function setupLimitAccountPanels() {
  const container = document.getElementById('accountsSettingsDetails');
  let added = false;
  for (const form of state.settings?.limitAccountForms || []) {
    if (form.kind !== 'credential' || document.getElementById(`${form.id}AccountGroup`)) continue;
    const panel = limitAccountPanelsApi.createCredentialPanel(form, {
      document,
      translate: t,
      onToggle: ({ id }) => setExternalAccountExpanded(id, !state[`${id}AccountExpanded`]),
      onOpen: (form) => window.tokenMonitor.openExternal(limitAccountPanelsApi.resolveOpenUrl(form, {
        document,
        provider: externalProviderForAccount(form.id)
      })),
      onClear: ({ id }) => clearAccountCredential(id),
      onSave: async ({ id, messages, failedKey }, values, clearInput) => {
        if (id === 'claude' && legacyAccountOwners.claude.editor.accountId !== 'legacy') values.claudeWebAccountId = legacyAccountOwners.claude.editor.accountId;
        const editorRevision = legacyAccountOwners.claude.editor.revision;
        const unchanged = () => (id !== 'claude' || editorRevision + 2 === legacyAccountOwners.claude.editor.revision)
          && Object.entries(values).every(([key, value]) => {
            const input = document.getElementById(`${key}Input`);
            return !input || input.value === String(value);
          });
        let cleared = false;
        const result = await saveAccountCredential(id, values, { messages, failedKey, clearInput: () => {
          if (unchanged()) { clearInput(); cleared = true; }
        } });
        if (id === 'claude' && result?.saved && cleared) {
          legacyAccountOwners.claude.editor.open = false;
          legacyAccountOwners.claude.editor.accountId = 'new';
          renderClaudeOrganizationChoices([]);
          renderExternalProviderStatus(id);
        }
        return result;
      },
      onFieldChange: (form, field, value) => saveAccountFormSetting(form, field, value),
      onFieldError: ({ id, failedKey }, error) => {
        setAccountPanelMessage(id, { key: failedKey, params: { message: error.message } });
        renderExternalProviderStatus(id);
      }
    });
    const catalogIndex = LIMIT_PROVIDERS.findIndex((provider) => provider.id === form.id);
    const nextGroup = LIMIT_PROVIDERS.slice(catalogIndex + 1)
      .map((provider) => limitProviderAccountGroup(provider.id))
      .find((group) => group?.parentElement === container);
    container.insertBefore(panel, nextGroup || null);
    if (form.accountSlots && !form.accountSlotOwner) {
      const details = panel.querySelector('.cursor-settings-details');
      if (form.id === 'volcengine') {
        // Migration retains local credentials completed by the environment.
        const retained = document.createElement('details');
        retained.id = 'volcengineFixedCredentialForm';
        retained.className = 'hidden';
        const summary = document.createElement('summary');
        summary.dataset.i18n = 'settings.slots.savedSource';
        summary.textContent = t(summary.dataset.i18n);
        retained.append(summary, ...details.children);
        details.append(retained);
      } else {
        for (const child of [...details.children]) child.remove();
      }
      const slotsPanel = window.TokenMonitorAccountSlotsPanel.createPanel({
        loginAction: window.tokenMonitor[form.id],
        form, label: LIMIT_PROVIDERS.find(provider => provider.id === form.id).label,
        document, t, ipc: window.tokenMonitor.limits.accountSlots, forms: limitAccountPanelsApi,
        maskEmail: email => state.settings?.maskLimitAccountEmails === true ? accountIdentityApi.maskEmailAddress(email) : email,
        preserveScroll: preserveSettingsPanelScroll, openExternal: url => window.tokenMonitor.openExternal(url),
        copyToClipboard: text => copyToClipboard(text),
        onChanged: slots => { accountSlotLists[form.id] = slots; render(); renderExternalProviderStatus(form.id); void refreshStats(); }
      });
      accountSlotPanels.set(form.id, slotsPanel);
      panel.querySelector('.cursor-settings-details').prepend(slotsPanel.element);
    }
    added = true;
    setExternalAccountExpanded(form.id, false);
    limitAccountPanelsApi.syncCredentialFields(form, { document, settings: state.settings });
    renderExternalProviderStatus(form.id);
  }
  if (added) initSettingsAnimationWrappers();
}

function limitProviderAccountGroup(providerId) {
  const groupId = LIMIT_PROVIDER_ACCOUNT_NODES[providerId]?.group;
  return (groupId || limitAccountForm(providerId))
    ? document.getElementById(groupId || `${providerId}AccountGroup`)
    : null;
}

function limitProviderAccountStatus(providerId) {
  const statusId = LIMIT_PROVIDER_ACCOUNT_NODES[providerId]?.status;
  return (statusId || limitAccountForm(providerId))
    ? document.getElementById(statusId || `${providerId}AccountStatus`)
    : null;
}

// Where to get a credential lives in the add-account editor, beside its form.
function limitProviderConnectionDetail(id, sources, readings, existingCard = null) {
  let extra = {};
  let controlsSignature;
  if (id === 'antigravity') {
    const mode = state.settings?.antigravityQuotaSource || 'cli';
    if (mode !== 'auto') {
      sources = sources.filter(source => source.id === mode);
      readings = readings.filter(reading => reading.source === mode);
    }
    extra = antigravityConnectionControls();
    controlsSignature = JSON.stringify([currentLocale(), mode, state.antigravityQuotaSourcePending]);
  }
  const card = window.TokenMonitorConnectionPresentation.createConnectionCard({
    document, t, sources, readings,
    liveSourceIds: window.TokenMonitorAccountSlotsPanel.liveSourceIds(id),
    ...extra
  });
  if (!controlsSignature || !card) return card;
  card.dataset.controlsSignature = controlsSignature;
  // Keep the mounted selector and any open popover through reading updates.
  if (existingCard?.dataset.controlsSignature === controlsSignature) {
    existingCard.querySelector('.connection-source-list').replaceWith(card.querySelector('.connection-source-list'));
    return existingCard;
  }
  return card;
}

function antigravityQuotaSourceNeedsConfirmation(currentValue, nextValue) {
  if (nextValue === currentValue || nextValue === 'cli') return false;
  if (currentValue === 'oauth' && nextValue === 'auto') return false;
  return nextValue === 'auto' || nextValue === 'oauth';
}

function antigravityConnectionControls() {
  const select = document.createElement('select');
  select.id = 'antigravityQuotaSourceSelect';
  select.className = 'connection-source-select';
  for (const value of ['cli', 'auto', 'oauth']) {
    const option = document.createElement('option');
    option.value = value;
    option.textContent = t(`settings.limits.antigravityQuotaSource.${value}`);
    option.dataset.selectDescription = `settings.limits.antigravityQuotaSource.${value}Desc`;
    select.append(option);
  }
  const currentValue = state.settings?.antigravityQuotaSource || 'cli';
  if (state.antigravityQuotaSourcePending === currentValue) {
    state.antigravityQuotaSourcePending = '';
  }
  select.value = currentValue;
  select.addEventListener('change', () => {
    const nextValue = select.value;
    if (antigravityQuotaSourceNeedsConfirmation(currentValue, nextValue)) {
      state.antigravityQuotaSourcePending = nextValue;
      select.value = currentValue;
      renderLimitProviderCheckboxes();
      return;
    }
    state.antigravityQuotaSourcePending = '';
    saveSettings({ antigravityQuotaSource: nextValue }).catch(() => {
      select.value = state.settings?.antigravityQuotaSource || 'cli';
    });
  });

  const pending = state.antigravityQuotaSourcePending;
  let notice = null;
  if (pending === 'auto' || pending === 'oauth') {
    notice = document.createElement('div');
    notice.className = 'limit-provider-confirm-notice';
    notice.setAttribute('role', 'alert');
    const message = document.createElement('p');
    message.className = 'settings-note';
    message.textContent = t(
      pending === 'oauth'
        ? 'settings.limits.antigravityQuotaSource.confirmOauth'
        : 'settings.limits.antigravityQuotaSource.confirmAuto'
    );
    const actions = document.createElement('div');
    actions.className = 'limit-provider-confirm-actions';
    const confirm = document.createElement('button');
    confirm.type = 'button';
    confirm.id = 'antigravityQuotaSourceConfirmButton';
    confirm.className = 'limit-provider-confirm-accept';
    confirm.textContent = t('settings.limits.antigravityQuotaSource.confirmAction');
    confirm.addEventListener('click', () => {
      if (state.antigravityQuotaSourcePending !== pending) return;
      const wasFocused = document.activeElement === confirm;
      state.antigravityQuotaSourcePending = '';
      saveSettings({ antigravityQuotaSource: pending }).then(() => {
        if (wasFocused && document.activeElement === document.body) {
          document.getElementById(select.id)?.focus({ preventScroll: true });
        }
      }).catch(() => {});
    });
    const cancel = document.createElement('button');
    cancel.type = 'button';
    cancel.id = 'antigravityQuotaSourceCancelButton';
    cancel.className = 'limit-provider-confirm-cancel';
    cancel.textContent = t('settings.common.cancel');
    cancel.addEventListener('click', () => {
      state.antigravityQuotaSourcePending = '';
      renderLimitProviderCheckboxes();
      document.getElementById(select.id)?.focus({ preventScroll: true });
    });
    actions.append(confirm, cancel);
    notice.append(message, actions);
  }
  return { control: select, controlLabelFor: select.id, notice };
}

// Account rows render after the provider list, so the lanes they attribute
// arrive later; swap just that provider's card (or Antigravity's live list so
// its open menu or confirmation stays intact) when they change.
window.TokenMonitorAccountSlotsPanel.onLiveSourcesChange((id) => {
  const card = els.limitProviderCheckboxes?.querySelector(`.limit-provider-row[data-provider="${id}"] .limit-provider-connection-sources`);
  if (!card) return;
  const sources = limitProviderPresentationApi.connectionSources(id, state.settings?.limitConnectionSources || []);
  const readings = enabledLimitProviderSet().has(id) ? strictLocalProviderStatuses(id) : [];
  const next = limitProviderConnectionDetail(id, sources, readings, card);
  if (next !== card) card.replaceWith(next);
});

// Single entry point for the provider options accordion. The drag gesture also
// needs to collapse and restore it, so the class/aria bookkeeping cannot stay
// inside the disclosure's own click handler.
function setLimitProviderSettingsExpanded(providerId) {
  state.limitProviderSettingsExpanded = providerId || '';
  if (state.limitProviderSettingsExpanded !== 'antigravity' && state.antigravityQuotaSourcePending) {
    state.antigravityQuotaSourcePending = '';
    const card = els.limitProviderCheckboxes?.querySelector('.limit-provider-row[data-provider="antigravity"] .limit-provider-connection-sources');
    if (card) {
      card.querySelector('.limit-provider-confirm-notice')?.remove();
      delete card.dataset.controlsSignature;
    }
    // The DOM changed outside the renderer, so the same choice must render again.
    state.limitProviderRenderSignature = '';
  }
  const rows = els.limitProviderCheckboxes?.querySelectorAll('.limit-provider-row[data-provider]') || [];
  for (const row of rows) {
    const disclosure = row.querySelector('.limit-provider-main');
    const container = row.querySelector(':scope > .accordion-animated-container');
    if (!disclosure || !container) continue;
    const open = row.dataset.provider === state.limitProviderSettingsExpanded;
    disclosure.setAttribute('aria-expanded', String(open));
    row.classList.toggle('expanded', open);
    accountShellApi.setDisclosureBody(disclosure, container, open);
  }
}

// Provider-scoped options, rendered under their own row rather than in the
// section footer, which is reserved for settings that apply to every provider.
const LIMIT_PROVIDER_SETTINGS = {
  claude: [{
    key: 'claudePrepaidBalanceEnabled',
    titleKey: 'settings.limits.prepaidBalance',
    descKey: 'settings.limits.prepaidBalanceDesc',
    requiresConfiguredKey: 'claudeWebCookieConfigured',
    defaultValue: true
  }, {
    key: 'claudeCliFallbackEnabled',
    titleKey: 'settings.limits.claudeCliFallback',
    descKey: 'settings.limits.claudeCliFallbackDesc',
    defaultValue: true
  }],
  codex: [{
    key: 'codexResetForecastEnabled',
    titleKey: 'settings.limits.codexResetForecast',
    descKey: 'settings.limits.codexResetForecastDesc',
    defaultValue: false
  }],
  workbuddy: [{
    key: 'workbuddyQuotaTotalEnabled',
    titleKey: 'settings.workbuddy.showQuotaTotal',
    descKey: 'settings.workbuddy.showQuotaTotalDesc',
    defaultValue: false
  }],
  opencode: [{
    key: 'opencodeLocalLimitsEnabled',
    titleKey: 'settings.limits.opencodeLocalLimits',
    descKey: 'settings.limits.opencodeLocalLimitsDesc',
    defaultValue: false
  }]
};

function limitProviderSettingsRenderSignature(readingDevices) {
  const settings = state.settings || {};
  const providerSignature = (provider) => {
    return [
      provider?.provider || '',
      provider?.status || '',
      Boolean(provider?.stale),
      provider?.source || '',
      provider?.sourceDetail || '',
      provider?.sourceDeviceId || '',
      provider?.accountKey || ''
    ];
  };
  const deviceSignature = (device) => [
    device?.deviceId || '',
    device?.hostname || '',
    (device?.limits?.providers || []).map((provider) => [
      provider?.provider || '',
      provider?.status || '',
      provider?.accountKey || ''
    ])
  ];
  const settingValues = Object.values(LIMIT_PROVIDER_SETTINGS).flatMap((entries) => entries.map((setting) => [
    setting.key,
    settings[setting.key],
    setting.requiresConfiguredKey ? Boolean(settings[setting.requiresConfiguredKey]) : true
  ]));
  return JSON.stringify({
    locale: currentLocale(),
    mode: state.mode,
    hubUrl: settings.hubUrl || '',
    settings: [
      settings.limitsEnabled !== false,
      [...enabledLimitProviderSet()].sort(),
      limitProviderOrderApi.orderedLimitProviders(desktopLimitProviders(), settings.limitProviderOrder).map(({ id }) => id),
      settings.deviceId || '',
      settings.antigravityQuotaSource,
      state.antigravityQuotaSourcePending,
      settingValues,
      state.limitProviderSettingsExpanded
    ],
    usageItems: [...enabledLimitProviderSet()].sort().map((id) => [id, limitProviderUsageItemRows(id)]),
    // The connection card reads this device's own rows, which the Hub aggregate
    // can hide behind a newer reading from another device.
    connectionReadings: [...enabledLimitProviderSet()].sort().map((id) => [id, strictLocalProviderStatuses(id)
      .map((row) => [row.status || '', Boolean(row.stale), row.source || '', row.sourceDetail || ''])]),
    query: limitProviderQuery(),
    readingDevices,
    providers: (state.stats?.limits?.providers || []).map(providerSignature),
    devices: (state.stats?.devices || []).map(deviceSignature)
  });
}

function limitProviderSettingsList(providerId, settings, reusableInputs = null) {
  const list = document.createElement('div');
  list.className = 'settings-nested-list limit-provider-settings-list';
  for (const setting of settings) {
    // Same shape as Start at login: the description is a sibling of the input,
    // not part of the title cell, so the switch stays on the title's line and
    // the note wraps full-width underneath instead of squeezing it onto its own
    // row.
    const canReset = setting.key === 'workbuddyQuotaTotalEnabled';
    const item = document.createElement(canReset ? 'div' : 'label');
    item.className = 'checkbox-label settings-item';
    const copy = document.createElement('span');
    copy.className = 'settings-item-text';
    const title = document.createElement('span');
    title.className = 'settings-item-title';
    title.textContent = t(setting.titleKey);
    copy.append(title);
    const inputKey = `${providerId}:${setting.key}`;
    const existingInput = reusableInputs?.get(inputKey);
    const input = existingInput || document.createElement('input');
    input.type = 'checkbox';
    const available = !setting.requiresConfiguredKey || Boolean(state.settings?.[setting.requiresConfiguredKey]);
    const storedValue = state.settings?.[setting.key];
    const defaultValue = setting.defaultValue !== false;
    input.checked = available && (storedValue === undefined ? defaultValue : storedValue !== false);
    input.disabled = !available;
    item.classList.toggle('is-disabled', !available);
    if (!existingInput) {
      input.addEventListener('change', async () => {
        await saveSettings({ [setting.key]: input.checked });
        if (setting.key === 'codexResetForecastEnabled') {
          clearCodexResetForecastRetryTimer();
          state.codexResetForecast = null;
          state.codexResetForecastRequestedAt = 0;
          if (input.checked) await refreshCodexResetForecast({ force: true });
        }
      });
    }
    const desc = document.createElement('span');
    desc.className = 'settings-note settings-item-desc';
    desc.textContent = t(setting.descKey);
    item.append(copy, input, desc);
    if (canReset) {
      desc.id = 'workbuddyQuotaTotalNote';
      input.setAttribute('aria-describedby', desc.id);
      input.setAttribute('aria-label', title.textContent);
      addRenderedSettingReset(item, copy, title, setting.key);
      const reset = copy.querySelector('.settings-reset-button');
      if (reset) reset.id = 'resetWorkbuddyQuotaTotalButton';
    }
    list.append(item);
  }
  return list;
}

// The checklist of what a provider's card draws, read off an unfiltered render
// of its records so it can only name rows the card really has (see
// shared/limits/usageItems). A hidden item the records no longer draw stays
// listed, marked unavailable, so it can still be shown again. The renders are
// kept until the records, the settings or the locale change: the list's render
// signature asks for them on every pass.
let limitUsageItemsCache = null;
function limitProviderUsageItemRows(providerId) {
  const records = state.stats?.limits?.providers || [];
  const locale = currentLocale();
  const cache = limitUsageItemsCache;
  if (!cache || cache.records !== records || cache.settings !== state.settings || cache.locale !== locale) {
    limitUsageItemsCache = { records, settings: state.settings, locale, byProvider: new Map() };
  }
  const cached = limitUsageItemsCache.byProvider.get(providerId);
  if (cached) return cached;
  const fallbackLabel = (itemId) => limitUsageItemsApi.usageItemFallbackLabel(providerId, itemId);
  const hidden = limitUsageItemsApi.hiddenUsageItemSet(state.settings?.limitProviderHiddenItems, providerId);
  const drawn = limitWindowsView.limitProviderUsageItems(records.filter((record) => record?.provider === providerId));
  const rows = drawn.map(({ id, label }) => ({ id, label: label || fallbackLabel(id), hidden: hidden.has(id), available: true }));
  const drawnIds = new Set(drawn.map(({ id }) => id));
  for (const id of hidden) {
    if (drawnIds.has(id)) continue;
    const label = fallbackLabel(id) || id;
    rows.push({ id, label, hidden: true, available: false });
  }
  limitUsageItemsCache.byProvider.set(providerId, rows);
  return rows;
}

function limitProviderUsageItemsList(providerId, items, reusableInputs = null) {
  const section = document.createElement('div');
  section.className = 'limit-provider-usage-items';
  const head = document.createElement('div');
  head.className = 'limit-provider-usage-items-head';
  const title = document.createElement('span');
  title.className = 'limit-provider-usage-items-title';
  title.textContent = t('settings.limits.usageItems');
  head.append(title);
  if (items.some((item) => item.hidden)) {
    const restore = document.createElement('button');
    restore.type = 'button';
    restore.className = 'reset-appearance-button reset-inline';
    restore.textContent = '↺';
    restore.setAttribute('aria-label', t('settings.limits.usageItemsRestore'));
    restore.addEventListener('click', () => commitLimitProviderHiddenItems(
      limitUsageItemsApi.restoreUsageItemDefaults(state.settings?.limitProviderHiddenItems, providerId)
    ));
    head.append(restore);
  }
  const list = document.createElement('div');
  list.className = 'limit-provider-usage-items-list';
  for (const entry of items) {
    const item = document.createElement('label');
    item.className = 'client-checkbox';
    const inputKey = `${providerId}:item:${entry.id}`;
    const existingInput = reusableInputs?.get(inputKey);
    const input = existingInput || document.createElement('input');
    input.type = 'checkbox';
    input.dataset.itemId = entry.id;
    input.checked = !entry.hidden;
    if (!existingInput) {
      input.addEventListener('change', () => commitLimitProviderHiddenItems(
        limitUsageItemsApi.setUsageItemHidden(state.settings?.limitProviderHiddenItems, providerId, entry.id, !input.checked)
      ));
    }
    const text = document.createElement('span');
    text.textContent = entry.available ? entry.label : t('settings.limits.usageItemUnavailable', { item: entry.label });
    item.setAttribute('aria-label', text.textContent);
    item.append(input, text);
    list.append(item);
  }
  section.append(head, list);
  return section;
}

// Applied locally before the write, so a second click made while the first is
// still in flight builds on it instead of on the value the first replaces.
function commitLimitProviderHiddenItems(next) {
  state.settings = { ...state.settings, limitProviderHiddenItems: next };
  saveSettings({ limitProviderHiddenItems: next }).catch(() => {});
}

async function onToolTrackingToggle() {
  // The rendered rows are the *visible* ones, so a search filter would make a
  // pure read of the DOM silently untrack every tracked client the query hides.
  // The saved value is the stored selection with the rendered checkboxes
  // applied over it, ordered by the full display order so an unfiltered toggle
  // still writes exactly the CSV it wrote before.
  const rendered = [...els.clientDisplayList.querySelectorAll('input[data-preference="track"]')]
    .map((cb) => [cb.dataset.client, cb.checked]);
  const checked = settingsListFilterApi.mergeRenderedSelection(
    new Set(String(Object.assign({}, state.settings, ...pendingSettingsPatches).clients || '').split(',').filter(Boolean)),
    rendered,
    KNOWN_CLIENTS.map(({ id }) => id)
  );
  await saveSettings({ clients: checked.join(',') });
  // `clients` is usage-structural, so settings:update schedules a latest-wins
  // usage reconciliation and the eventual collector runs its own full tick.
  // Forcing a refresh here would bypass that settling boundary, duplicate the
  // scan, and drag an all-provider limits refresh along. The extra stats pushes
  // would then repaint the whole settings panel under the pointer, which is what
  // made this checkbox stall while the eye and pin next to it did not (#471).
}

function onQoderTrackingToggle(checked) {
  const clients = Object.assign({}, state.settings, ...pendingSettingsPatches).clients;
  const saved = saveSettings({ clients: qoderDisplayApi.setTracked(clients, checked) });
  if (state.clientHealthExpanded === 'qoder') refillOpenClientHealthPanel();
  return saved;
}

async function onLimitProviderToggle() {
  // Merged rather than read straight off the DOM, for the same reason as
  // `onToolTrackingToggle`: a search filter hides rows, and a hidden row's
  // provider must not be dropped from the saved selection.
  const rendered = [...els.limitProviderCheckboxes.querySelectorAll('input[type=checkbox]')]
    .filter((cb) => cb.dataset.provider)
    .map((cb) => [cb.dataset.provider, cb.checked]);
  const checked = settingsListFilterApi.mergeRenderedSelection(
    enabledLimitProviderSet(),
    rendered,
    limitProviderOrderApi
      .orderedLimitProviders(desktopLimitProviders(), state.settings?.limitProviderOrder)
      .map(({ id }) => id)
  );
  const absent = limitProviderOrderApi.absentPluginProviders(
    state.pendingLimitProviderSelection?.limitProviders ?? state.settings?.limitProviders, desktopLimitProviders());
  const patch = { limitProviders: [...checked, ...absent].join(','), limitsEnabled: checked.length > 0 || absent.length > 0 };
  // LimitsRuntime publishes its reconfigured snapshot synchronously before the
  // main process can send settings:push. Keep the renderer on the user's new
  // selection so that intervening stats frames cannot rebuild this checkbox
  // from the previous settings and visibly re-check it.
  const revision = ++state.limitProviderSelectionRevision;
  state.pendingLimitProviderSelection = { revision, ...patch };
  try {
    await saveSettings(patch);
    clearDisabledLimitProviderPendingChecks(new Set(checked));
    // settings:update reconfigures LimitsRuntime immediately. Its existing
    // snapshot and the newly enabled provider's eventual result arrive through
    // the normal stats push, so a forced usage + all-provider refresh here only
    // replaces stable account summaries with an interim snapshot and duplicates
    // collection work.
  } finally {
    if (state.pendingLimitProviderSelection?.revision === revision) {
      const wasLimitsAvailable = limitViewAvailable();
      state.pendingLimitProviderSelection = null;
      renderLimitProviderCheckboxes();
      if (wasLimitsAvailable !== limitViewAvailable()) {
        renderViewPreferences();
        renderSettingsSummaries();
      }
    }
  }
}

// The saved order covers every provider; only the enabled group is reordered
// on screen. See `mergeSubsetOrder`.
function limitProviderOrderWithEnabled(order) {
  const full = limitProviderOrderApi.normalizeLimitProviderOrder(state.settings?.limitProviderOrder, desktopLimitProviders());
  const merged = settingsListFilterApi.mergeSubsetOrder(full, order);
  return limitProviderOrderApi.preserveAbsentPluginOrder(state.settings?.limitProviderOrder, merged, desktopLimitProviders()).join(',');
}

function enabledLimitProviderOrder() {
  const enabled = enabledLimitProviderSet();
  return limitProviderOrderApi.normalizeLimitProviderOrder(state.settings?.limitProviderOrder, desktopLimitProviders())
    .filter(id => enabled.has(id));
}

async function onLimitProviderMove(providerId, direction) {
  const from = enabledLimitProviderOrder().indexOf(providerId);
  if (from >= 0) await onLimitProviderReorder(providerId, from + (direction === 'up' ? -1 : 1));
}

async function onLimitProviderReorder(providerId, targetIndex) {
  const order = enabledLimitProviderOrder();
  const from = order.indexOf(providerId);
  const to = Math.max(0, Math.min(order.length - 1, Number(targetIndex) || 0));
  if (from < 0 || from === to) return;
  order.splice(from, 1);
  order.splice(to, 0, providerId);
  await saveSettings({ limitProviderOrder: limitProviderOrderWithEnabled(order) });
}

async function onHomeLimitProviderVisibilityToggle(providerId) {
  const hidden = hiddenHomeLimitProviderSet();
  if (hidden.has(providerId)) hidden.delete(providerId);
  else hidden.add(providerId);
  await saveSettings({ hiddenHomeLimitProviders: [...hidden, ...limitProviderOrderApi.absentPluginProviders(state.settings?.hiddenHomeLimitProviders, desktopLimitProviders())].join(',') });
  renderHomeIfVisible();
}

async function onHomeLimitProviderMove(providerId, direction) {
  const next = limitProviderOrderApi.moveLimitProvider(homeLimitProviderOrderValue(), desktopLimitProviders(), providerId, direction);
  await saveSettings({ homeLimitProviderOrder: limitProviderOrderApi.preserveAbsentPluginOrder(homeLimitProviderOrderValue(), next.split(','), desktopLimitProviders()).join(',') });
  renderHomeIfVisible();
}

async function onHomeLimitProviderReorder(providerId, targetIndex) {
  const current = limitProviderOrderApi.normalizeLimitProviderOrder(homeLimitProviderOrderValue(), desktopLimitProviders()).join(',');
  const next = limitProviderOrderApi.reorderLimitProvider(homeLimitProviderOrderValue(), desktopLimitProviders(), providerId, targetIndex);
  if (next === current) return;
  await saveSettings({ homeLimitProviderOrder: limitProviderOrderApi.preserveAbsentPluginOrder(homeLimitProviderOrderValue(), next.split(','), desktopLimitProviders()).join(',') });
  renderHomeIfVisible();
}

async function resetHomeLimitProviderOrder() {
  await saveSettings({ homeLimitProviderOrder: '' });
  renderHomeIfVisible();
}

async function onPreferenceReorder(kind, id, targetIndex) {
  if (kind === 'homeLimitProvider') await onHomeLimitProviderReorder(id, targetIndex);
  else await onLimitProviderReorder(id, targetIndex);
}

function onPreferenceOrderKeydown(event, kind, id) {
  const moves = { ArrowUp: 'up', ArrowDown: 'down' };
  if (moves[event.key]) {
    event.preventDefault();
    if (kind === 'homeLimitProvider') void onHomeLimitProviderMove(id, moves[event.key]);
    else void onLimitProviderMove(id, moves[event.key]);
    return;
  }
  if (event.key === 'Home' || event.key === 'End') {
    event.preventDefault();
    const targetIndex = event.key === 'Home' ? 0 : Number.MAX_SAFE_INTEGER;
    void onPreferenceReorder(kind, id, targetIndex);
  }
}

function preserveSettingsPanelScroll(callback) {
  // A stats refresh can update many account panels in one synchronous pass.
  if (preservingSettingsPanelScroll || isRendererWindowHidden()) return callback();
  const panel = els.settingsPanel;
  if (!panel || panel.classList.contains('hidden')) return callback();
  const scrollTop = panel.scrollTop;
  const scrollLeft = panel.scrollLeft;
  const interactionRevision = settingsScrollInteractionRevision;
  const restore = () => {
    if (panel.scrollTop !== scrollTop) panel.scrollTop = scrollTop;
    if (panel.scrollLeft !== scrollLeft) panel.scrollLeft = scrollLeft;
  };
  preservingSettingsPanelScroll = true;
  let result;
  try {
    result = callback();
  } finally {
    preservingSettingsPanelScroll = false;
  }
  restore();
  if (typeof requestAnimationFrame === 'function') {
    requestAnimationFrame(() => {
      if (settingsScrollInteractionRevision === interactionRevision) restore();
    });
  }
  return result;
}

async function saveSettings(patch, syncContentBase) {
  for (const key of Object.keys(patch)) delete appearancePreview[key];
  const settingsPushRevision = state.settingsPushRevision;
  let next;
  pendingSettingsPatches.add(patch);
  try {
    next = await window.tokenMonitor.updateSettings(syncContentForm?.decoratePatch(patch, syncContentBase) || patch);
  } catch (error) {
    pendingSettingsPatches.delete(patch);
    syncContentForm?.reportSettingsError(error);
    console.error('Could not persist settings:', error);
    try { state.settings = await window.tokenMonitor.getSettings(); } catch (_) {}
    const trackingScanPending = String(error?.message || '').includes('tracking-scan-pending');
    if (trackingScanPending) state.toolPreferenceRenderSignature = '';
    applyEffectiveCurrencyRates();
    preserveSettingsPanelScroll(syncSettingsForm);
    if (isSettingsSurfaceVisible()) render(); else statsRenderScheduler.request();
    restartTimer();
    maybeUpdateBarsIcon();
    if (trackingScanPending) {
      window.alert(t('settings.tools.trackingScanPending'));
    }
    throw error;
  }
  pendingSettingsPatches.delete(patch);
  applyPersistedSettings(next, settingsPushRevision);
  if (patch.showTrayProviderBadge !== undefined) {
    await deliverTrayProviderIcons(patch.showTrayProviderBadge === true);
  }
  return true;
}

// The resolved settings of a write that went through settings:update in main,
// whether the renderer sent it as a patch or as an account credential command.
function applyPersistedSettings(next, settingsPushRevision) {
  setRendererSettings(next);
  void refreshAccountSlotPanels();
  applyEffectiveCurrencyRates();
  // settings:update broadcasts the normalized settings before resolving the
  // IPC request. The push already ran the full sync; repeating it when the
  // promise resolves rebuilds the provider rows a second time and restarts
  // their accordion/switch layout transition.
  if (state.settingsPushRevision === settingsPushRevision) {
    preserveSettingsPanelScroll(syncSettingsForm);
    if (isSettingsSurfaceVisible()) render(); else statsRenderScheduler.request();
  }
  restartTimer();
  maybeUpdateBarsIcon();
}

function renderHomeIfVisible() {
  if (state.breakdown === 'home') render();
}

function updateTitleFit() {
  const measure = document.querySelector('.app-title-measure');
  const container = document.querySelector('.app-title');
  if (!measure || !container) return;
  if (state.settings?.titleIconOnly || els.shell.classList.contains('title-icon-only')) {
    els.shell.classList.remove('title-collapsed');
    return;
  }
  const dotSpace = (els.liveDot?.offsetWidth || 4) + 5;
  // 4px buffer so the swap happens just before clipping would visibly start.
  const collapse = measure.scrollWidth + 4 > container.clientWidth - dotSpace;
  els.shell.classList.toggle('title-collapsed', collapse);
}

if (typeof ResizeObserver === 'function') {
  const tb = document.querySelector('.titlebar');
  if (tb) new ResizeObserver(updateTitleFit).observe(tb);
}

window.addEventListener('blur', () => cancelTokenRateBoost());

function renderNotchPageChoices() {
  window.TokenMonitorNotchPageSettings?.render({ document, container: document.getElementById('notchPageChoices'),
    settings: state.settings, catalog: state.pluginCatalog, t,
    resetButton: document.getElementById('resetNotchPageOrderButton'),
    save: async patch => { await saveSettings(patch); },
    place: async (ref, placed) => { await pluginApi.place(ref, 'notch', placed); },
    pluginIcon: (name, identityIcon, presentation) => window.TokenMonitorPluginViews?.navigationIcon(document, { icon: name, identityIcon, presentation }, 14),
    createRowDrag: config => rowDragControllerApi.createRowDragController({
      dragSort: verticalDragSortApi, getScrollPanel: () => els.settingsPanel,
      preserveScroll: preserveSettingsPanelScroll, ...config
    }),
    formatError: error => window.TokenMonitorPluginSettings.actionErrorMessage(error, t)
  });
}

// ---- Plugins -------------------------------------------------------------
// The catalog (from main) decides which plugin views exist; the view host
// paints resolved views into Home and reports what is visible, so main only
// samples sources something on screen, or a background rule, needs.
const pluginBridge = window.tokenMonitor.plugins || null;
pluginViewHost = pluginViewsApi && pluginBridge ? pluginViewsApi.createPluginViewHost({
  document,
  window,
  t,
  services: {
    app: window.tokenMonitor,
    updatesBlocked: ids => pluginSettingsPanel?.blocksUpdate(ids) === true,
    setUpdatingPlugins: (ids, updating) => pluginSettingsPanel?.setUpdatingPlugins(ids, updating),
    native: {
      quota: limitWindowsView,
      credentials: call => window.TokenMonitorPluginCredentials.create({ document, call, t, localize: value => window.TokenMonitorPluginLocalized.localize(value, state.settings?.language),
        statusInHeader: container => Boolean(container.closest('[data-limit-module]')) }),
      quotaProvider: (id, label, record, color) => renderLimitProviderSolo(id, label, record, color),
      quotaGroup: (id, label, records, color) => renderLimitProviderGroup(id, label, records, color)
    },
    navigate: openViewFromTray
  },
  getContext: () => ({ period: state.period, source: state.settings?.hubMode, stats: state.stats }),
  onLoaded: () => { void maybeUpdateBarsIcon(); renderFloatingBubbleContent(); },
  onDemand: (surface, refs) => pluginBridge.setDemand(surface, refs),
  motionAllowed: () => !prefersReducedMotion(),
  motionMode: () => tokenNumberAnimationApi.normalize(state.settings?.tokenNumberAnimation),
  isSurfaceActive: (surface, container) => !isRendererWindowHidden() && !state.floatingBubble.collapsed
    && (surface === 'settings' ? isSettingsPanelOpen() : !isSettingsPanelOpen()
      || (surface === 'page' && Boolean(container?.closest('#pluginMainPanel'))))
}) : null;
const pluginLimitSettings = pluginViewHost ? window.TokenMonitorPluginLimitSettings.create({
  document, host: pluginViewHost,
  getModules: () => state.pluginCatalog?.limits?.modules || [],
  getView: module => state.pluginCatalog?.plugins?.find(plugin => plugin.id === module.pluginId && plugin.status === 'active')?.views?.find(view => view.id === module.settingsView && view.surfaces.includes('settings')),
  isVisible: (module, container) => container.isConnected && isSettingsSurfaceVisible()
    && state.settingsSections?.limits && state.limitProviderSettingsExpanded === module.id
    && !container.closest('.is-filtered-out, .settings-list-group.hidden')
}) : null;
if (pluginLimitSettings) {
  new MutationObserver(records => {
    if (records.some(({ target }) => target === els.shell || target === els.settingsPanel
      || target === document.getElementById('limitsSettingsDetails')
      // Rows sit in the list or, when disabled, in its collapsible group.
      || target.id === 'limitProviderDisabledGroup'
      || (els.limitProviderCheckboxes.contains(target) && (target.classList.contains('limit-provider-row')
        || (target.classList.contains('accordion-animated-container') && target.parentElement?.classList.contains('limit-provider-row')))))) pluginLimitSettings.reconcile();
  }).observe(els.shell, { subtree: true, attributes: true, attributeFilter: ['class'] });
}
pluginContent = pluginViewHost ? window.TokenMonitorPluginContent.create({ document,
  host: { mount: (container, view, context) => pluginViewHost.mount(container, view.ref, 'page', context), unmount: container => pluginViewHost.unmount(container) },
  getViews: () => (state.pluginCatalog?.plugins || []).filter(plugin => plugin.status === 'active').flatMap(plugin => plugin.views || []),
  selection: target => state.pluginCatalog?.contentSelections?.[target]
}) : null;
pluginMainPages = pluginViewHost ? window.TokenMonitorPluginMainPages.create({
  document, container: document.getElementById('pluginMainPanel'), headingContainer: document.getElementById('pluginPageHeading'), actionsContainer: document.getElementById('pluginPageActions'), host: pluginViewHost, t,
  openWindow: ref => pluginBridge.openPage(ref),
  formatError: error => window.TokenMonitorPluginSettings.actionErrorMessage(error, t)
}) : null;
if (pluginViewHost) new MutationObserver(() => { pluginViewHost.refreshDemand(); syncPluginLimitsDemand(); }).observe(els.shell, { attributes: true, attributeFilter: ['class'] });
let pluginCatalogKey = '';
let pluginLimitReadingsKey = '';

function applyPluginCatalog(list) {
  if (!list) return list;
  state.pluginCatalog = list;
  pluginLimitSettings?.reconcile();
  // Home and the theme chips depend only on which plugins and views are
  // active; process metrics refresh every few seconds and must not re-render.
  const readingsKey = JSON.stringify(list.limits?.providers);
  const readingsChanged = readingsKey !== pluginLimitReadingsKey;
  pluginLimitReadingsKey = readingsKey;
  const key = JSON.stringify([list.limits?.modules, list.contentSelections, list.contentOrder, (list.plugins || []).map((plugin) => [plugin.id, plugin.name, plugin.status, plugin.revision,
    (plugin.views || []).map((view) => [view.ref, view.title, view.surfaces, view.placements?.page, view.placements?.notch]), plugin.skins, plugin.revision])]);
  if (key !== pluginCatalogKey) {
    pluginCatalogKey = key;
    state.limitProviderRenderSignature = '';
    if (isSettingsSurfaceVisible()) renderLimitProviderCheckboxes();
    render();
    renderNavigationPluginContent();
    renderThemePresetChips();
    renderNotchPageChoices();
    renderFloatingBubbleContent();
    syncPluginLimitsDemand();
    void deliverTrayProviderIcons();
    if (isSettingsSurfaceVisible()) preserveSettingsPanelScroll(renderViewPreferences);
  } else if (readingsChanged) {
    state.limitProviderRenderSignature = '';
    renderHomeIfVisible();
    renderFloatingBubbleContent();
    void maybeUpdateBarsIcon();
    if (isSettingsSurfaceVisible()) renderLimitProviderCheckboxes();
  }
  refreshPluginLimitCredentialStatuses();
  return list;
}

async function loadPluginCatalog() {
  try {
    const list = applyPluginCatalog(await pluginBridge.list());
    try { applyPluginCatalogUpdates(await pluginBridge.catalog()); } catch (_) {}
    return list;
  }
  catch (error) {
    // Initial failure must resolve the pending restored page. Later transient
    // failures retain the last known catalog until a successful refresh.
    if (!state.pluginCatalog) applyPluginCatalog({ enabled: false, plugins: [] });
    throw error;
  }
}

function applyPluginCatalogUpdates(catalog) {
  pluginUpdateCount = catalog.entries.filter(entry => entry.status === 'update').length;
  renderSettingsSummaries();
  return catalog;
}

pluginApi = pluginBridge ? {
  list: loadPluginCatalog,
  forgetCredentials: id => pluginBridge.forgetCredentials(id),
  orderContent: async (target, refs) => applyPluginCatalog(await window.tokenMonitorTrustedPlugins.orderContent(target, refs)),
  selectContent: async (target, ref) => applyPluginCatalog(await window.tokenMonitorTrustedPlugins.selectContent(target, ref)),
  setEnabled: async (id, enabled, initialSetup) => applyPluginCatalog(await pluginBridge.setEnabled(id, enabled, initialSetup)),
  setBackground: async (id, enabled) => applyPluginCatalog(await pluginBridge.setBackground(id, enabled)),
  restart: async (id) => applyPluginCatalog(await pluginBridge.restart(id)),
  reload: async () => applyPluginCatalog(await pluginBridge.reload()),
  place: async (ref, surface, placed) => applyPluginCatalog(await pluginBridge.place(ref, surface, placed)),
  openPage: async ref => {
    const page = pluginPageOptions().find(page => page.ref === ref);
    if (!page) throw new Error(t('plugins.page.enableFirst'));
    openViewFromTray(page.id);
    document.querySelector('#pluginPageHeading .plugin-main-heading:not(.hidden) h2')?.focus({ preventScroll: true });
  },
  getSettings: id => pluginBridge.getSettings(id),
  updateSettings: (id, input) => pluginBridge.updateSettings(id, input),
  catalog: async () => applyPluginCatalogUpdates(await pluginBridge.catalog()),
  recover: async id => applyPluginCatalog(await pluginBridge.recover(id)),
  discoverCatalog: async force => applyPluginCatalogUpdates(await pluginBridge.discoverCatalog(force)),
  catalogDetails: (source, id) => pluginBridge.catalogDetails(source, id),
  closeCatalogDetails: () => pluginBridge.closeCatalogDetails(),
  catalogReadmeImage: (documentId, index) => pluginBridge.catalogReadmeImage(documentId, index),
  configureUpdates: async (id, value) => applyPluginCatalogUpdates(await pluginBridge.configureUpdates(id, value)),
  catalogPreview: (source, id, version) => pluginBridge.catalogPreview(source, id, version),
  addSource: async input => applyPluginCatalogUpdates(await pluginBridge.addSource(input)),
  refreshSource: async id => applyPluginCatalogUpdates(await pluginBridge.refreshSource(id)),
  removeSource: async id => applyPluginCatalogUpdates(await pluginBridge.removeSource(id)),
  importPackage: kind => pluginBridge.importPackage(kind),
  install: async (token, options) => applyPluginCatalog(await pluginBridge.install(token, options)),
  cancelInstall: token => pluginBridge.cancelInstall(token),
  rollback: async id => applyPluginCatalog(await pluginBridge.rollback(id)),
  uninstall: async (id, options) => applyPluginCatalog(await pluginBridge.uninstall(id, options)),
  openFolder: () => pluginBridge.openFolder()
} : null;

pluginSettingsPanel = pluginApi && window.TokenMonitorPluginSettings
  ? window.TokenMonitorPluginSettings.createPluginSettingsPanel({
    mountSettings: (container, view) => pluginViewHost.mount(container, view.ref, 'settings', { descriptor: view }),
    unmountSettings: container => pluginViewHost.unmount(container),
    document,
    container: document.getElementById('pluginSettingsList'),
    t,
    api: pluginApi,
    getLocale: currentLocale,
    onOpenExternal: (url) => window.tokenMonitor.openExternal(url),
    onCopyText: (text) => window.tokenMonitor.copyText(text),
    setDetailTooltip: limitWindowsView.setDetailTooltip,
    onApplySkin: (skin) => queueAppearanceColorChange(() => applyPluginSkin(skin)),
    onPlaced: () => renderSettingsSummaries(),
    getEnabled: () => state.settings.pluginsEnabled !== false,
    onSetEnabled: async (enabled) => {
      await saveSettings({ pluginsEnabled: enabled });
      renderSettingsSummaries();
      return pluginApi.list();
    }
  }) : null;

async function refreshPluginCatalog() {
  if (!pluginApi) return;
  if (state.settingsSections?.plugins && pluginSettingsPanel && !pluginSettingsPanel.isInteracting()) {
    await pluginSettingsPanel.refresh();
    renderSettingsSummaries();
    return;
  }
  try { await pluginApi.list(); } catch (_) {}
}

// The tray bitmap has no DOM to observe, so its demand is the plugin items in
// the custom layout whenever that layout is the one being drawn.
function syncPluginTrayDemand() {
  if (!pluginViewHost) return;
  const refs = state.settings?.showTrayIcon !== false && state.settings?.trayContent === 'custom'
    ? trayLayoutApi.trayLayoutPluginRefs(state.settings?.trayCustomLayout) : [];
  if (!isRendererWindowHidden() && state.floatingBubble.collapsed && state.settings?.floatingBubbleContent === 'custom') {
    refs.push(...trayLayoutApi.trayLayoutPluginRefs(state.settings.floatingBubbleCustomLayout));
  }
  pluginViewHost.setExplicitDemand('tray', [...new Set(refs)]);
}

function pluginTrayViews(layout) {
  const views = {};
  for (const ref of trayLayoutApi.trayLayoutPluginRefs(layout)) {
    views[ref] = pluginViewHost?.state('tray', ref) || null;
  }
  return views;
}

async function applyPluginSkin(skin) {
  // Main resolves the active author manifest and commits palette + tokens
  // together. Never send the renderer's copy of the skin as trusted settings.
  await saveSettings({ pluginSkinRef: skin.ref });
  buildAppearanceColorControls();
  renderSettingsSummaries();
}

async function applyAppearancePluginSkin(skin, chip) {
  const container = els.themePresetChips;
  if (container.getAttribute('aria-busy') === 'true') return;
  container.querySelector('.plugin-action-error')?.remove();
  for (const control of container.querySelectorAll('button')) control.removeAttribute('aria-describedby');
  const skinKey = JSON.stringify(skin);
  let settingsRevision;
  const restoreFocus = document.activeElement === chip;
  container.setAttribute('aria-busy', 'true');
  try {
    await queueAppearanceColorChange(() => {
      settingsRevision = state.settingsPushRevision;
      return applyPluginSkin(skin);
    });
  }
  catch (error) {
    // saveSettings refreshes the form before rethrowing. Reattach to the same
    // skin after that refresh, but discard failures from superseded settings.
    if (state.settingsPushRevision !== settingsRevision) return;
    const target = container.contains(chip) ? chip
      : [...container.querySelectorAll('button')].find(control => control.dataset.pluginSkin === skinKey);
    if (!target) return;
    const notice = document.createElement('p'); notice.className = 'plugin-action-error';
    notice.id = 'theme-plugin-skin-error';
    notice.setAttribute('role', 'alert'); notice.setAttribute('aria-atomic', 'true');
    notice.textContent = window.TokenMonitorPluginSettings.actionErrorMessage(error, t);
    target.setAttribute('aria-describedby', notice.id); container.append(notice);
    if (restoreFocus && (document.activeElement === document.body || document.activeElement === chip)) target.focus({ preventScroll: true });
  } finally { container.setAttribute('aria-busy', 'false'); }
}

if (pluginBridge) {
  pluginBridge.onViews((payload) => {
    pluginViewHost?.update(payload);
    if (payload?.surface === 'tray') { void maybeUpdateBarsIcon(); renderFloatingBubbleContent(); }
  });
  pluginBridge.onChanged(() => void refreshPluginCatalog());
}

let hibernateRevealPending = false;

function signalHibernateRevealIfReady() {
  if (!hibernateRevealPending || !initialSettingsApplied || !state.stats) return;
  hibernateRevealPending = false;
  window.tokenMonitor.signalAppearanceReady?.();
}

async function init() {
  // Subscribe before querying: a native appearance/accessibility change can
  // arrive while the initial state round trip is in flight.
  const materialPush = window.tokenMonitor.onNativeMaterialState;
  if (typeof materialPush === 'function') {
    materialPush((next) => {
      nativeMaterialRevision += 1;
      nativeMaterialState = glassRenderingApi.normalizeNativeMaterialState(next);
      glassRenderingApi.applyNativeMaterialClasses(nativeMaterialState);
      if (state.settings) applyAppearanceSettings(Object.assign({}, state.settings, ...pendingSettingsPatches, appearancePreview));
    });
  }
  const materialQueryRevision = nativeMaterialRevision;
  try {
    const initialMaterial = await window.tokenMonitor.getNativeMaterialState?.();
    if (materialQueryRevision === nativeMaterialRevision && initialMaterial) {
      nativeMaterialState = glassRenderingApi.normalizeNativeMaterialState(initialMaterial);
      glassRenderingApi.applyNativeMaterialClasses(nativeMaterialState);
    }
  } catch (_) {}
  // Subscribed before the app-info round trip, not after: a theme flipped while
  // that call is in flight would otherwise be missed until the next flip. The
  // seeded value then only fills in when no push has already answered.
  let systemUiThemeSeeded = false;
  const applySystemUiTheme = (dark) => {
    systemUiThemeSeeded = true;
    if (dark === state.systemDarkUi) return;
    state.systemDarkUi = dark;
    // Two caches carry baked-in ink and both go stale here: the generated bitmap
    // for the current mode, and the provider bitmaps main holds for the usage
    // modes. Repainting only the first leaves a black provider icon sitting on a
    // taskbar that just turned dark.
    void maybeUpdateBarsIcon();
    void deliverTrayProviderIcons();
  };
  let notchCapabilitiesSeeded = false;
  window.tokenMonitor.onNotchCapabilitiesPush?.((value) => {
    notchCapabilitiesSeeded = true;
    state.notchCapabilities = value;
    syncNotchCapabilities();
  });
  window.tokenMonitor.onSystemUiThemePush?.((payload) => applySystemUiTheme(payload?.dark === true));
  try { state.appInfo = await window.tokenMonitor.getAppInfo?.(); } catch (_) {}
  if (!windowsBackdropApi.supportsWindowsMica(state.appInfo?.osRelease)) {
    els.windowsBackdropInput?.querySelectorAll('option[value="mica"], option[value="mica-alt"]').forEach(option => option.remove());
  }
  setupSettingResets();
  if (!notchCapabilitiesSeeded) state.notchCapabilities = state.appInfo?.notchCapabilities || null;
  syncNotchCapabilities();
  // Seeding assigns directly: the rest of init delivers both icon sets anyway,
  // and settings have not loaded yet, so repainting from here would only churn.
  if (!systemUiThemeSeeded) state.systemDarkUi = state.appInfo?.systemDarkUi === true;
  if (els.aboutVersion) els.aboutVersion.textContent = state.appInfo?.version ? `v${state.appInfo.version}` : '—';
  state.settings = await window.tokenMonitor.getSettings();
  if (state.settings.periodTabOrder?.length) ensureVisiblePeriod(state.settings.periodTabOrder);
  await refreshAccountSlotPanels();
  // Local appearance is sufficient for first reveal. Plugin discovery, sync,
  // updater and stats queries below must not hold the window off screen.
  // Tray startup also needs its saved appearance prepared before native show.
  applyVisibleSettingsAppearance();
  initialSettingsApplied = true;
  // A tray action can arrive at did-finish-load, before this asynchronous init
  // finishes. Replay it now, before the window can announce appearance, so the
  // first painted frame is the requested view or settings section.
  flushPendingTrayOpen();
  // The first snapshot can still be scanning when the window shows; paint each
  // view's loading shape now rather than the page's static zeros.
  if (!state.stats) renderAppContent();
  const hibernateReveal = new URLSearchParams(window.location.search).get('hibernateReveal') === '1';
  if (hibernateReveal) {
    // Do not reveal the recreated popover on the static zero defaults. Wait for
    // the first real stats snapshot; the main process still falls back after
    // its short wake timeout if stats do not arrive.
    hibernateRevealPending = true;
    signalHibernateRevealIfReady();
  } else if (state.windowVisible) {
    const signalAppearanceReady = () => window.tokenMonitor.signalAppearanceReady?.();
    // A retained WebContentsView can be document.hidden until its native host
    // shows. Prepare it now, without waiting on animation frames that pause while
    // hidden.
    if (document.hidden) signalAppearanceReady();
    else requestAnimationFrame(() => requestAnimationFrame(signalAppearanceReady));
  }
  try { await pluginApi?.list(); } catch (_) {}
  syncPluginTrayDemand();
  syncContentForm?.syncSettings();
  await syncContentForm?.refresh(false);
  applyEffectiveCurrencyRates();
  deliverTrayProviderIcons();

  state.appUpdate = await window.tokenMonitor.getAppUpdateState();
  renderAppUpdatePill();
  renderSettingsAppUpdateRow();
  window.tokenMonitor.onAppUpdatePush?.((payload) => {
    state.appUpdate = payload;
    renderAppUpdatePill();
    renderSettingsAppUpdateRow();
    renderAutomaticAppUpdateControl();
    syncSettingResets();
    if (els.appUpdatePopover.matches(':popover-open')) renderAppUpdatePopover(payload);
  });
  if (state.appInfo?.loginItemSupported) {
    state.settings.startAtLogin = Boolean(state.appInfo.loginItemOpenAtLogin);
  }
  syncSettingsForm();
  initialSettingsApplied = true;
  diagnosticsPanel?.render();
  publishViewState();
  await refreshHubInfo();
  void refreshHubBuildStatus();
  await refreshTokscaleStatus();
  restartTimer();
  try {
    const status = await window.tokenMonitor.getStreamStatus?.();
    if (status) {
      state.streamConnected = Boolean(status.connected);
      state.mode = status.mode || state.mode;
      state.streamFailure = status.connected ? null : (status.reason ? { reason: status.reason, detail: status.detail ?? null } : null);
      setLiveDot(state.streamConnected);
      renderSyncPanel();
    }
  } catch (_) {}
  await refreshStats();
  restartTimer();
  updateTitleFit();
}

periodTabs.addEventListener('click', (event) => {
  const tab = event.target.closest('.tab');
  if (!tab) return;
  if (tab === els.monthPeriodTab && fixedPeriodRangesApi.slotForSelection(state.period) === 'month') {
    event.stopPropagation();
    setPeriodMenuOpen(!state.periodMenuOpen, { focus: state.periodMenuOpen ? '' : 'current' });
    return;
  }
  setPeriodMenuOpen(false);
  if (!setPeriod(tab.dataset.period)) return;
  syncPeriodTabs();
  state.periodMotionActive = true;
  render();
  state.periodMotionActive = false;
});

for (const button of els.monthPeriodMenu?.querySelectorAll('[data-fixed-period]') || []) {
  button.addEventListener('click', async (event) => {
    event.stopPropagation();
    const selection = fixedPeriodRangesApi.normalizeMonthMode(button.dataset.fixedPeriod);
    setPeriodMenuOpen(false, { restoreFocus: true });
    const changed = setPeriod(selection);
    state.settings.periodMonthMode = selection;
    syncPeriodTabs();
    if (changed) {
      state.periodMotionActive = true;
      render();
      state.periodMotionActive = false;
    }
    await saveSettings({ periodMonthMode: selection });
  });
}

els.monthPeriodTab?.addEventListener('keydown', (event) => {
  if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return;
  event.preventDefault();
  setPeriodMenuOpen(true, { focus: event.key === 'ArrowUp' ? 'last' : 'first' });
});

els.monthPeriodMenu?.addEventListener('keydown', (event) => {
  if (event.key === 'Tab') {
    setPeriodMenuOpen(false);
    return;
  }
  const buttons = periodMenuButtons();
  const currentIndex = buttons.findIndex((button) => button === event.target);
  fixedPeriodRangesApi.handlePeriodMenuNavigation(event, {
    currentIndex,
    itemCount: buttons.length,
    focusIndex: focusPeriodMenuButton
  });
});

async function saveDefaultUsageRange(value) {
  const selection = fixedPeriodRangesApi.normalizeMonthMode(value);
  state.settings.periodMonthMode = selection;
  if (fixedPeriodRangesApi.slotForSelection(state.period) === 'month') setPeriod(selection);
  syncPeriodTabs();
  render();
  await saveSettings({ periodMonthMode: selection });
}

els.periodMonthModeInput?.addEventListener('change', () => saveDefaultUsageRange(els.periodMonthModeInput.value));

document.addEventListener('click', (event) => {
  if (!state.periodMenuOpen) return;
  if (els.monthPeriodMenu?.contains(event.target) || els.monthPeriodTab?.contains(event.target)) return;
  setPeriodMenuOpen(false);
});

document.addEventListener('keydown', (event) => {
  if (event.key !== 'Escape') return;
  if (state.periodMenuOpen) {
    event.preventDefault();
    setPeriodMenuOpen(false, { restoreFocus: true });
  }
});

els.pinButton.addEventListener('click', (event) => {
  // Pointer focus would keep .window-actions:focus-within true after the cursor
  // leaves, pinning the hover-only controls open. Keyboard activation keeps
  // focus so the controls remain reachable without a pointer.
  if (event.detail > 0) els.pinButton.blur();
  saveSettings({ windowBehavior: nextWindowBehavior(currentWindowBehavior()) });
});
initFooterActionDisclosure();
els.settingsButton.addEventListener('click', (event) => {
  showSettingsSection();
  els.settingsPanel.classList.toggle('hidden');
  const settingsOpen = isSettingsPanelOpen();
  if (settingsOpen) {
    resetMainViewSettings();
    syncSettingsForm();
  } else {
    syncModeSelect?.close();
    syncContentForm?.closeHelp();
    appearanceColorPicker.close();
    displaySettings?.close();
    resetSettingsListSearch();
    stopWindowShortcutRecording();
    state.untrackedWithDataProbed = null;
  }
  els.shell.classList.toggle('settings-open', settingsOpen);
  syncPluginLimitsDemand();
  if (!settingsOpen && event.detail > 0) els.settingsButton.blur();
  if (!settingsOpen && mainPluginContentRestoreBreakdown !== null) {
    // Recompose against the latest native DOM without rebuilding the page or
    // changing the navigation popover. A close with no redraw keeps its mounts.
    const renderedBreakdown = mainPluginContentRestoreBreakdown;
    mainPluginContentRestoreBreakdown = null;
    // A Settings change can pick a new breakdown before its first native render.
    if (renderedBreakdown === state.breakdown) renderMainPluginContent();
    renderNavigationPluginContent();
  }
  els.shell.style.transform = 'translateZ(0)';
  requestAnimationFrame(() => { els.shell.style.transform = ''; });
});
els.saveSettingsButton.addEventListener('click', async () => {
  if (hubSaveBusy || !hubDraftHasChanges()) return;
  hubSaveBusy = true;
  hubSaveError = false;
  syncHubConnectionUi();
  syncHubSaveButton();
  try {
    const submittedEditRevision = clientConnectionEditRevision;
    const submittedHubFields = hubDraftValuesFromInputs();
    const patch = { ...submittedHubFields };
    if (state.settings?.hubMode === 'client' && els.hubProfileNameInput) {
      patch.hubProfileAction = { type: hubProfileAdding ? 'add' : 'save', name: els.hubProfileNameInput.value };
    }
    if (Object.prototype.hasOwnProperty.call(submittedHubFields, 'hubHostPort')) {
      patch.hubHostPort = Number(submittedHubFields.hubHostPort) || 17321;
    }
    const submittedHubRevisions = Object.fromEntries(
      Object.keys(submittedHubFields).map((field) => [field, hubDraftRevisions[field]])
    );
    hubSaveInFlightRevisions = submittedHubRevisions;
    try {
      await saveSettings(patch);
    } catch (_) {
      hubSaveError = true;
      return;
    }
    if (patch.hubProfileAction) {
      hubProfileAdding = false;
      hubProfileNameDraft = null;
    }
    reconcileHubDraftsAfterSave(submittedHubFields, submittedHubRevisions);
    finishClientConnectionSave(submittedHubRevisions, submittedEditRevision);
    await refreshHubInfo();
    void refreshHubBuildStatus();
    await refreshStats();
  } finally {
    hubSaveInFlightRevisions = null;
    hubSaveBusy = false;
    syncHubDraftFields();
    syncHubSaveButton();
  }
});

// While a Hub switch is in flight the fields still hold the previous Hub.
els.syncConnectionEdit?.addEventListener('click', () => {
  if (!hubSaveBusy) beginClientConnectionEdit({ focus: true });
});
els.syncConnectionCancel?.addEventListener('click', cancelClientConnectionEdit);

els.hubProfileNameInput?.addEventListener('input', () => {
  const savedName = state.settings?.hubProfiles?.find(profile => profile.id === state.settings?.activeHubProfileId)?.name || '';
  hubProfileNameDraft = els.hubProfileNameInput.value === savedName ? null : els.hubProfileNameInput.value;
  beginClientConnectionEdit();
  syncHubSaveButton();
});
function beginHubProfileAdd() {
  if (hubSaveBusy || clientConnectionEditing || clientConnectionHasDraft()) return;
  hubProfileAdding = true;
  hubProfileNameDraft = '';
  els.hubProfileNameInput.value = '';
  for (const field of ['hubUrl', 'secret']) {
    const inputId = HUB_DRAFT_FIELDS.find(([name]) => name === field)[1];
    els[inputId].value = '';
    markHubDraftDirty(field);
  }
  beginClientConnectionEdit();
  syncHubDraftFields();
  els.hubProfileNameInput.focus({ preventScroll: true });
}

async function changeHubProfile(action) {
  if (hubSaveBusy || clientConnectionEditing || clientConnectionHasDraft()) return;
  hubSaveBusy = true;
  hubSaveError = false;
  syncHubConnectionUi();
  syncHubSaveButton();
  try {
    await saveSettings({ hubProfileAction: action });
    await refreshHubInfo();
    void refreshHubBuildStatus();
    await refreshStats();
  } catch (_) {
    hubSaveError = true;
  } finally {
    hubSaveBusy = false;
    syncHubDraftFields();
  }
}
els.hubProfileSelect?.addEventListener('change', () => {
  const value = els.hubProfileSelect.value;
  if (value === HUB_PROFILE_ADD_VALUE) {
    els.hubProfileSelect.value = state.settings?.activeHubProfileId || '';
    beginHubProfileAdd();
  } else if (value !== state.settings?.activeHubProfileId) {
    void changeHubProfile({ type: 'select', id: value });
  }
});
els.hubProfileRemove?.addEventListener('click', async () => {
  if (hubSaveBusy) return;
  // Remove discards the open edit of the profile being removed.
  cancelClientConnectionEdit();
  await changeHubProfile({ type: 'delete', id: state.settings?.activeHubProfileId });
});

els.hubModeOptions.addEventListener('change', async (event) => {
  const target = event.target;
  if (target !== els.hubModeOptions) return;
  if (target.value === 'icloud' && state.appInfo?.platform !== 'darwin') {
    syncHubModeUi();
    return;
  }
  // A failed save belongs to the mode it was made in.
  hubSaveError = false;
  syncHubConnectionUi();
  await saveSettings({ hubMode: target.value });
  await refreshHubInfo();
  void refreshHubBuildStatus();
  await refreshStats();
});

// Both, not just the mark: either one reveals the reading on hover, so a click or hold that
// only worked on one of them would leave the other looking broken. The suppression listener
// must be registered before the existing toggle listener so a long hold does not also toggle
// the persisted speed/burn framing when its pointerup synthesizes a click.
els.appTitleMark?.addEventListener('pointerdown', startTokenRateBoost);
els.liveDot?.addEventListener('pointerdown', startTokenRateBoost);
els.appTitleMark?.addEventListener('lostpointercapture', (event) => {
  // A normal pointerup has already entered settling before capture is released. Only an
  // unexpected loss while boosting is a cancellation; otherwise the release animation would
  // be cut off immediately by the browser's follow-up lostpointercapture event.
  cancelTokenRateBoost(event, { preserveSettling: true });
});
els.liveDot?.addEventListener('lostpointercapture', (event) => {
  cancelTokenRateBoost(event, { preserveSettling: true });
});
els.appTitleMark?.addEventListener('click', suppressTokenRateClickAfterHold);
els.liveDot?.addEventListener('click', suppressTokenRateClickAfterHold);
els.appTitleMark?.addEventListener('click', toggleTokenRateMode);
els.liveDot?.addEventListener('click', toggleTokenRateMode);
if (els.liveTokenRate && els.liveTokenRateCard && els.liveTokenRateCardBody) {
  bindLiveTokenRateCard(els.liveTokenRate, els.liveTokenRateCard, els.liveTokenRateCardBody, () => renderLiveTokenRate(true));
}
els.liveTokenRate?.addEventListener('click', toggleTokenRateMode);

els.languageInput?.addEventListener('change', async () => {
  await saveSettings({ language: els.languageInput.value });
});

els.currencyInput?.addEventListener('change', async () => {
  await saveSettings({ currency: els.currencyInput.value });
});

els.currencyRateModeAuto?.addEventListener('change', async () => {
  if (!els.currencyRateModeAuto.checked) return;
  const code = currentCurrency();
  if (code === 'USD') return;
  const next = { ...(state.settings?.currencyRates || {}) };
  delete next[code];                       // auto = no override
  await saveSettings({ currencyRates: next });
});

els.currencyRateModeManual?.addEventListener('change', async () => {
  if (!els.currencyRateModeManual.checked) return;
  const code = currentCurrency();
  if (code === 'USD') return;
  const current = Number(state.settings?.currencyRatesEffective?.[code]);  // seed with the live rate
  const seed = Number(formatRate(current)) || 1;                            // stored == what's shown
  await saveSettings({ currencyRates: { ...(state.settings?.currencyRates || {}), [code]: seed } });
  els.currencyRateOverrideInput?.focus();
});

els.currencyRateOverrideInput?.addEventListener('change', async () => {
  const code = currentCurrency();
  if (code === 'USD') return;
  const next = { ...(state.settings?.currencyRates || {}) };
  const num = Number(els.currencyRateOverrideInput.value);
  if (Number.isFinite(num) && num > 0) next[code] = num;
  else delete next[code];                  // cleared/invalid -> revert to auto
  await saveSettings({ currencyRates: next });
});

els.hubHttpsToggle?.addEventListener('click', () => {
  if (!els.hubHttpsBody) return;
  const nextOpen = els.hubHttpsBody.hidden;
  els.hubHttpsBody.hidden = !nextOpen;
  els.hubHttpsToggle.setAttribute('aria-expanded', String(nextOpen));
});

els.hubSecretCopyButton?.addEventListener('click', () => {
  copyToClipboard(els.hubSecretInput.value, els.hubSecretCopyButton);
});

els.hubSecretRegenButton?.addEventListener('click', async () => {
  if (!window.tokenMonitor.regenerateHubSecret) return;
  const info = await window.tokenMonitor.regenerateHubSecret();
  state.hubInfo = info;
  state.settings = { ...state.settings, hubHostSecret: info.secret };
  els.hubSecretInput.value = info.secret;
  renderHubStatus();
});
els.secretPasteButton?.addEventListener('click', async () => {
  try {
    const text = await navigator.clipboard.readText();
    if (text) {
      els.secretInput.value = text.trim();
      markHubDraftDirty('secret');
    }
  } catch (_) {}
});
async function saveLimitsRefresh(value) {
  // Adaptive carries its own baseline, so the stored interval is left alone and
  // comes back unchanged when a fixed option is selected again.
  await saveSettings(value === 'adaptive'
    ? { limitsRefreshMode: 'adaptive' }
    : { limitsRefreshMode: 'fixed', limitsRefreshMs: Number(value) });
  await refreshStats({ force: true });
}
els.limitsRefreshInput.addEventListener('change', async () => {
  await saveLimitsRefresh(els.limitsRefreshInput.value);
});
els.showLimitSourceInput.addEventListener('change', async () => {
  await saveSettings({ showLimitSource: els.showLimitSourceInput.checked });
});
els.maskLimitAccountEmailsInput.addEventListener('change', async () => {
  await saveSettings({ maskLimitAccountEmails: els.maskLimitAccountEmailsInput.checked });
  renderHomeIfVisible();
});
// While a record is open the add button starts a new one in its place; over
// a new one it closes the sheet.
for (const input of els.showLimitUsedInputs || []) {
  input.addEventListener('change', async () => {
    if (input.checked) await saveSettings({ showLimitUsed: input.value === 'used' });
  });
}
for (const [field, inputId] of HUB_DRAFT_FIELDS) {
  els[inputId]?.addEventListener('input', () => markHubDraftDirty(field));
  if (CLIENT_CONNECTION_FIELDS.includes(field)) {
    els[inputId]?.addEventListener('focus', () => beginClientConnectionEdit());
  }
}
els.syncUploadIntervalInput?.addEventListener('change', async () => {
  await saveSettings({ syncUploadIntervalMs: Number(els.syncUploadIntervalInput.value) });
});
els.deviceIconInput?.addEventListener('change', async event => {
  const select = event.currentTarget;
  select.disabled = true;
  deviceIconsApi.syncDeviceIconSelect(select);
  try { await saveDeviceIcon(state.settings.deviceId, select.value, select.dataset.detectedKind); }
  finally { select.disabled = false; syncHubDraftFields(); }
});
els.collectionCadenceInput?.addEventListener('change', async () => {
  const value = els.collectionCadenceInput.value;
  await saveSettings(value === 'live' || value === 'smart'
    ? { collectionMode: value }
    : { collectionMode: 'interval', collectionIntervalMs: Number(value) });
});
document.getElementById('fullUsageScanButton')?.addEventListener('click', async (event) => {
  const button = event.currentTarget;
  const status = document.getElementById('fullUsageScanStatus');
  const translate = (element, key) => {
    element.dataset.i18n = key;
    element.textContent = t(key);
  };
  button.disabled = true;
  translate(button, 'settings.fullScan.running');
  delete status.dataset.i18n;
  status.textContent = '';
  try {
    const result = await window.tokenMonitor.scanFullUsage();
    if (result !== 'done') translate(status, `settings.fullScan.${result}`);
  } catch (error) {
    console.log(`[refresh] full scan failed: ${error.message}`);
    translate(status, 'settings.fullScan.failed');
  } finally {
    button.disabled = false;
    translate(button, 'settings.fullScan.start');
  }
});
els.wslScanInput?.addEventListener('change', async () => {
  await saveSettings({ wslScanEnabled: els.wslScanInput.checked });
});
els.exportAutoInput?.addEventListener('change', async () => {
  await saveSettings({ exportAutoEnabled: els.exportAutoInput.checked });
});
els.exportPickDirButton?.addEventListener('click', async () => {
  const result = await window.tokenMonitor.pickExportDir();
  if (result?.ok) await saveSettings({ exportDir: result.dir });
});
els.exportIntervalInput?.addEventListener('change', async () => {
  await saveSettings({ exportIntervalMs: Number(els.exportIntervalInput.value) });
});
els.exportNowButton?.addEventListener('click', async () => {
  els.exportNowButton.disabled = true;
  try {
    const result = await window.tokenMonitor.exportNow();
    if (result?.ok) {
      els.exportNowButton.textContent = t('settings.export.manualDone');
      setTimeout(() => { els.exportNowButton.textContent = t('settings.export.manualNow'); }, 1600);
    } else if (result && !result.canceled) {
      els.exportNowButton.textContent = t('settings.export.manualFailed');
      setTimeout(() => { els.exportNowButton.textContent = t('settings.export.manualNow'); }, 1600);
    }
  } finally {
    els.exportNowButton.disabled = false;
  }
});

// Escape clears the field rather than closing the settings panel: while a
// filter is on, that is what the key is expected to undo.
function bindSettingsListSearch(input, apply) {
  if (!input) return;
  input.addEventListener('input', () => apply(input.value));
  input.addEventListener('search', () => apply(input.value));
  input.addEventListener('keydown', (event) => {
    if (event.key !== 'Escape' || !input.value) return;
    event.preventDefault();
    event.stopPropagation();
    input.value = '';
    apply('');
  });
}

bindSettingsListSearch(els.clientDisplaySearchInput, (value) => {
  state.toolSearchQuery = value;
  renderToolPreferences();
  // The Cursor row's checkbox is disabled from the account status, which is
  // re-applied by the status render rather than by the list render. Filtering
  // re-creates that row outside a stats tick, so re-apply it here too.
  renderCursorStatus();
});

bindSettingsListSearch(els.limitProviderSearchInput, (value) => {
  state.limitProviderSearchQuery = value;
  renderLimitProviderCheckboxes();
});
els.resetGlassButton.addEventListener('click', async () => {
  els.glassInput.value = String(defaultAppearance.glassOpacity);
  applyAppearanceFromControls();
  await saveSettings({ glassOpacity: defaultAppearance.glassOpacity });
});
for (const [key, mode] of nativeGlassTintSettings) {
  els[`${key}Input`]?.addEventListener('input', applyAppearanceFromControls);
  els[`${key}Input`]?.addEventListener('change', saveAppearanceFromControls);
  els[`${key}Reset`]?.addEventListener('click', async () => {
    const value = macBackdropApi.normalizeLiquidGlassTint(undefined, mode);
    els[`${key}Input`].value = String(value);
    applyAppearanceFromControls();
    await saveSettings({ [key]: value });
  });
}
els.resetDepthButton.addEventListener('click', async () => {
  els.blurInput.value = String(defaultAppearance.glassBlur);
  applyAppearanceFromControls();
  await saveSettings({ glassBlur: defaultAppearance.glassBlur });
});
els.resetBackgroundImageOpacityButton?.addEventListener('click', async () => {
  els.backgroundImageOpacityInput.value = String(defaultAppearance.backgroundImageOpacity);
  applyAppearanceFromControls();
  await saveSettings({ backgroundImageOpacity: defaultAppearance.backgroundImageOpacity });
});
els.glassInput.addEventListener('input', applyAppearanceFromControls);
els.blurInput.addEventListener('input', applyAppearanceFromControls);
els.backgroundImageOpacityInput?.addEventListener('input', applyAppearanceFromControls);
els.zoomInput.addEventListener('input', applyAppearanceFromControls);
els.chooseBackgroundImageButton?.addEventListener('click', () => { void changeBackgroundImage(); });
els.clearBackgroundImageButton?.addEventListener('click', () => { void changeBackgroundImage(true); });
void loadBackgroundImage();
els.resetThemeColorsButton?.addEventListener('click', () => {
  const slot = activeThemeKey;
  return queueAppearanceColorChange(() => commitThemeColors(slot === 'themeColors' ? storedThemeColors(themeBaseColors(slot)) : {}, true, slot));
});
els.resetVendorColorsButton?.addEventListener('click', () => queueAppearanceColorChange(() => commitVendorColors({})));
els.textSizeInput?.addEventListener('change', async () => {
  await saveSettings({ textSize: fontSettingsApi.normalizeTextSize(els.textSizeInput.value) });
});
els.interfaceFontPreset?.addEventListener('change', () => handleFontPresetChange('interface'));
els.displayFontPreset?.addEventListener('change', () => handleFontPresetChange('display'));
els.interfaceFontInput?.addEventListener('input', previewFontSettings);
els.displayFontInput?.addEventListener('input', previewFontSettings);
els.interfaceFontInput?.addEventListener('change', saveFontSettingsFromControls);
els.displayFontInput?.addEventListener('change', saveFontSettingsFromControls);
els.resetInterfaceFontButton?.addEventListener('click', () => resetInterfaceFont());
els.resetDisplayFontButton?.addEventListener('click', () => resetDisplayFont());
els.applyThemeCodeButton?.addEventListener('click', () => { void pasteAndApplyThemeCode(); });
els.copyThemeCodeButton?.addEventListener('click', () => { void copyCurrentThemeCode(); });
els.themeCodeInput?.addEventListener('keydown', (event) => {
  if (event.key !== 'Enter') return;
  event.preventDefault();
  void applyThemeCodeFromInput();
});
els.themeCodeInput?.addEventListener('input', invalidateThemeCodeFeedback);
function setSettingsAccordionExpanded(group, toggle, details, expanded) {
  if (!group || !toggle || !details) return;
  const open = Boolean(expanded);
  toggle.setAttribute('aria-expanded', String(open));
  details.classList.toggle('hidden', !open);
  details.inert = !open;
  group.classList.toggle('expanded', open);
}
function setupSettingsAccordion(group, toggle, details, onExpandedChange) {
  if (!group || !toggle || !details) return;
  toggle.addEventListener('click', () => {
    setSettingsAccordionExpanded(group, toggle, details, details.classList.contains('hidden'));
    onExpandedChange?.(!details.classList.contains('hidden'));
  });
  setSettingsAccordionExpanded(group, toggle, details, false);
}

setupSettingsAccordion(els.appUpdateNotes, els.appUpdateNotesToggle, els.appUpdateNotesDetails);
setupSettingsAccordion(els.advancedSettingsGroup, els.advancedSettingsToggle, els.advancedSettingsDetails);
function closeAppearanceColorPickerOnCollapse(expanded) {
  if (!expanded) appearanceColorPicker.close();
}
setupSettingsAccordion(els.themeAdvancedGroup, els.themeAdvancedToggle, els.themeAdvancedDetails, closeAppearanceColorPickerOnCollapse);
setupSettingsAccordion(els.themeVendorGroup, els.themeVendorToggle, els.themeVendorDetails, closeAppearanceColorPickerOnCollapse);
setupSettingsAccordion(els.appearanceLegacyGroup, els.appearanceLegacyToggle, els.appearanceLegacyDetails);
setupSettingsAccordion(els.edgeDockMoreOptionsGroup, els.edgeDockMoreOptionsToggle, els.edgeDockMoreOptionsDetails);
setupSettingsAccordion(els.notchMoreOptionsGroup, els.notchMoreOptionsToggle, els.notchMoreOptionsDetails);
for (const input of els.systemGlassInputs || []) {
  input.addEventListener('change', () => {
    if (input.checked) saveAppearanceFromControls();
  });
}
els.windowsBackdropInput?.addEventListener('change', () => saveSettings({
  windowsBackdrop: windowsGlassApi.normalizeWindowsBackdropMode(els.windowsBackdropInput.value)
}));
els.macBackdropInput?.addEventListener('change', saveAppearanceFromControls);
for (const input of els.reduceMotionInputs || []) {
  input.addEventListener('change', async () => {
    if (!input.checked) return;
    state.settings.reduceMotion = applyReduceMotionPreference(input.value);
    if (els.liveTokenRateCard.matches(':popover-open')) renderLiveTokenRate();
    pluginViewHost?.refreshMotion();
    await saveAppearanceFromControls();
  });
}
els.liveDotInput.addEventListener('change', saveAppearanceFromControls);

els.toolIconsInput.addEventListener('change', async () => {
  state.settings.showToolIcons = els.toolIconsInput.checked;
  renderHomeIfVisible();
  await saveAppearanceFromControls();
});
els.titleIconInput.addEventListener('change', saveAppearanceFromControls);
els.tokenNumberAnimationInput?.addEventListener('change', saveAppearanceFromControls);
els.showCompactTotalTokensInput.addEventListener('change', async () => {
  await saveAppearanceFromControls();
});
els.showLiveTokenRateInput.addEventListener('change', async () => {
  state.settings.showLiveTokenRate = els.showLiveTokenRateInput.checked;
  const liveRateHasScope = state.settings.showLiveTokenRate
    && tokenRateApi.isSharedSyncMode(state.settings.hubMode);
  els.liveTokenRateScopeRow?.classList.toggle('hidden', !liveRateHasScope);
  renderLiveTokenRate();
  await saveAppearanceFromControls();
  renderLiveTokenRate();
});
function saveLiveTokenRateScope(scope) {
  return saveSettings({ liveTokenRateScope: scope });
}
els.liveTokenRateScopeInput?.addEventListener('change', () => saveLiveTokenRateScope(
  els.liveTokenRateScopeInput.value === 'device' ? 'device' : 'all'
));
els.compactTokenUnitsInput?.addEventListener('change', async () => {
  await saveAppearanceFromControls();
});
window.addEventListener('resize', () => {
  if (!numberAnimHandle) fitTotalNumber();
  refreshFloatingBubbleBitmapForDeviceScale();
});
els.swapSettingsRefreshInput.addEventListener('change', () => {
  applyControlLayout(els.swapSettingsRefreshInput.checked);
  void saveAppearanceFromControls();
});
els.discordRpcInput.addEventListener('change', saveAppearanceFromControls);
els.windowBehaviorInput.addEventListener('change', () => saveSettings({ windowBehavior: els.windowBehaviorInput.value }));
els.keepAboveTaskbarInput?.addEventListener('change', () => saveSettings({ keepAboveTaskbar: els.keepAboveTaskbarInput.checked }));
els.floatingBubbleInput.addEventListener('change', () => {
  state.settings.floatingBubbleEnabled = els.floatingBubbleInput.checked;
  els.floatingBubbleOptions?.classList.toggle('hidden', !els.floatingBubbleInput.checked);
  refreshTrayComposers();
  saveSettings({ floatingBubbleEnabled: els.floatingBubbleInput.checked });
});
// The dock needs positionable, non-activating windows and a global cursor
// read; Linux (Wayland in particular) offers neither reliably, so the option is
// only offered on macOS and Windows.
function edgeDockAvailable() {
  const platform = state.appInfo?.platform;
  return platform === 'darwin' || platform === 'win32';
}

function syncDockSizeControls(surface) {
  const sizes = (els[`${surface}SizeInputs`] || []).map((input) => input.value);
  const size = sizes.includes(state.settings?.[`${surface}Size`]) ? state.settings[`${surface}Size`] : surface === 'edgeDockBubble' ? 'inherit' : 'medium';
  for (const input of els[`${surface}SizeInputs`] || []) input.checked = input.value === size;
  els[`${surface}CustomScaleRow`]?.classList.toggle('hidden', size !== 'custom');
  if (els[`${surface}CustomScaleInput`] && document.activeElement !== els[`${surface}CustomScaleInput`]) {
    els[`${surface}CustomScaleInput`].value = String(Math.round((Number(state.settings?.[`${surface}CustomScale`]) || 1) * 100));
    syncSliderRow(els[`${surface}CustomScaleInput`]);
  }
}

// Liquid Glass is offered on the same terms as the widget's own selector. A
// saved choice the system cannot draw shows as the Frosted Glass it falls back to.
// Appearance previews carry only the controls they own, so the notch style is
// read from the saved settings underneath them.
const NOTCH_HOVER_DELAY_DEFAULT_MS = 0;

// Hover duration applies only to hover-to-open.
function syncNotchHoverControls() {
  const action = state.settings?.notchHoverAction === 'open' ? 'open' : 'peek';
  for (const input of els.notchHoverActionInputs) input.checked = input.value === action;
  els.notchHoverDelayRow?.classList.toggle('hidden', action !== 'open');
  if (els.notchHoverDelayInput && document.activeElement !== els.notchHoverDelayInput) {
    const delay = Number(state.settings?.notchHoverDelay);
    els.notchHoverDelayInput.value = String(Number.isFinite(delay) ? delay : NOTCH_HOVER_DELAY_DEFAULT_MS);
  }
  syncNotchHoverDelayValue();
}

function syncNotchHoverDelayValue() {
  const value = els.notchHoverDelayRow?.querySelector('.slider-value');
  const input = els.notchHoverDelayInput;
  if (!input) return;
  const delay = Number(input.value);
  if (value) value.textContent = `${(delay / 1000).toFixed(1)} s`;
  syncSettingResetVisibility(els.resetNotchHoverDelayButton, input, delay === NOTCH_HOVER_DELAY_DEFAULT_MS);
}

function syncNotchStyleInput(preview) {
  if (!els.notchStyleInput) return;
  const settings = Object.assign({}, state.settings, ...pendingSettingsPatches, preview);
  syncMacStyleSelect(els.notchStyleInput, settings?.notchStyle || 'inherit', nativeMaterialState.liquidGlassSupported === true);
}

// Liquid Glass options hide where it cannot be drawn, and a saved Liquid Glass
// choice shows the Frosted Glass the surface falls back to.
function syncMacStyleSelect(select, style, liquidGlassAvailable) {
  for (const value of ['liquid-glass', 'liquid-glass-clear']) {
    const option = select.querySelector(`option[value="${value}"]`);
    if (option) option.hidden = option.disabled = !liquidGlassAvailable;
  }
  select.value = macBackdropApi.isLiquidGlassBackdrop(style) && !liquidGlassAvailable ? 'vibrancy' : style;
}

function syncEdgeDockMacBackdropInput(preview) {
  if (!els.edgeDockMacBackdropInput) return;
  const settings = Object.assign({}, state.settings, ...pendingSettingsPatches, preview);
  syncMacStyleSelect(els.edgeDockMacBackdropInput,
    macBackdropApi.normalizeEdgeDockBackdropMode(settings?.edgeDockMacBackdrop),
    nativeMaterialState.liquidGlassSupported === true);
}

function syncNotchCapabilities() {
  els.notchRunningIndicatorRow?.classList.toggle('hidden', state.notchCapabilities?.rings === false);
}

function syncDockControls() {
  if (!els.edgeDockInput) return;
  const available = edgeDockAvailable();
  els.edgeDockFeature?.classList.toggle('hidden', !available);
  const enabled = available && state.settings?.edgeDockEnabled === true;
  els.edgeDockInput.checked = enabled;
  els.edgeDockOptions?.classList.toggle('hidden', !enabled);
  const side = state.settings?.edgeDockSide === 'left' ? 'left' : 'right';
  const allDisplays = state.settings?.edgeDockAllDisplays === true;
  if (els.edgeDockAllDisplaysInput) els.edgeDockAllDisplaysInput.checked = allDisplays;
  const floating = !allDisplays && Number.isFinite(state.settings?.edgeDockFloatingX);
  for (const input of els.edgeDockSideInputs || []) input.checked = !floating && input.value === side;
  const modes = (els.edgeDockModeInputs || []).map((input) => input.value);
  const mode = modes.includes(state.settings?.edgeDockMode) ? state.settings.edgeDockMode : 'autoHide';
  for (const input of els.edgeDockModeInputs || []) input.checked = input.value === mode;
  els.edgeDockTriggerRangeRow?.classList.toggle('hidden', mode === 'always' || floating);
  const triggerRange = state.settings?.edgeDockTriggerRange ?? 'rail';
  for (const input of els.edgeDockTriggerRangeInputs || []) input.checked = input.value === triggerRange;
  syncDockSizeControls('edgeDock');
  syncDockSizeControls('edgeDockBubble');
  syncDockSizeControls('notch');
  els.edgeDockHapticRow?.classList.toggle('hidden', state.appInfo?.platform !== 'darwin');
  if (els.edgeDockHapticInput) els.edgeDockHapticInput.checked = state.settings?.edgeDockHaptic !== false;
  if (els.edgeDockWarnColorsInput) els.edgeDockWarnColorsInput.checked = state.settings?.edgeDockWarnColors === true;
  if (els.edgeDockHistoryOpenModeInput) els.edgeDockHistoryOpenModeInput.value = state.settings?.edgeDockHistoryOpenMode ?? 'hover';
  if (els.edgeDockRunningIndicatorInput) els.edgeDockRunningIndicatorInput.checked = state.settings?.edgeDockRunningIndicatorEnabled !== false;
  syncEdgeDockMacBackdropInput();
  if (els.edgeDockWindowsBackdropInput) {
    els.edgeDockWindowsBackdropInput.value = windowsBackdropApi.normalizeWindowsDockBackdropMode(state.settings?.edgeDockWindowsBackdrop);
  }
  const notchAvailable = state.appInfo?.platform === 'darwin';
  const notchEnabled = notchAvailable && state.settings?.notchEnabled === true;
  els.notchFeature?.classList.toggle('hidden', !notchAvailable);
  if (els.notchInput) els.notchInput.checked = notchEnabled;
  els.notchOptions?.classList.toggle('hidden', !notchEnabled);
  renderNotchPageChoices();
  syncNotchStyleInput();
  for (const input of els.notchShapeInputs) input.checked = input.value === (state.settings?.notchShape || 'auto');
  syncNotchSummaryMode();
  if (els.notchSummaryInput) els.notchSummaryInput.checked = state.settings?.notchSummaryEnabled !== false;
  if (els.notchWarnColorsInput) els.notchWarnColorsInput.checked = state.settings?.notchWarnColors === true;
  if (els.notchRunningIndicatorInput) els.notchRunningIndicatorInput.checked = state.settings?.notchRunningIndicatorEnabled === true;
  syncNotchCapabilities();
  if (els.notchProgressiveBlurInput) els.notchProgressiveBlurInput.checked = state.settings?.notchProgressiveBlur !== false;
  if (els.notchHapticInput) els.notchHapticInput.checked = state.settings?.notchHaptic !== false;
  if (els.notchSwipeGesturesInput) els.notchSwipeGesturesInput.checked = state.settings?.notchSwipeGestures !== false;
  syncNotchHoverControls();
  if (els.notchHideSummaryInFullScreenInput) els.notchHideSummaryInFullScreenInput.checked = state.settings?.notchHideSummaryInFullScreen !== false;
  els.edgeDockComposerRow?.classList.toggle('hidden', !enabled);
  if (available) edgeDockComposer?.render();
  if (notchAvailable) notchItemsComposer?.render();
}

function syncNotchSummaryMode() {
  const mode = state.settings?.notchSummaryMode || 'sessions';
  if (els.notchSummaryModeInput) els.notchSummaryModeInput.value = mode;
}

function createDockItemsComposer(root, itemsKey) {
  return root && window.TokenMonitorEdgeDockComposer
    ? window.TokenMonitorEdgeDockComposer.createEdgeDockComposer({
      root, itemsKey,
      t,
      itemsApi: window.TokenMonitorEdgeDockItems,
      presentationApi: window.TokenMonitorEdgeDockPresentation,
      // Compose rapid edits against the latest submitted settings, even before
      // settings:update has replied or broadcast its normalized snapshot.
      getSettings: () => Object.assign({}, state.settings, ...pendingSettingsPatches),
      getStats: () => desktopSurfaceStats(),
      pluginView: ref => (state.pluginCatalog?.plugins || []).flatMap(plugin => (plugin.views || []).map(view => ({ ...view, status: plugin.status, identityIcon: plugin.identityIcon, presentation: plugin.presentation }))).find(view => view.ref === ref),
      pluginMark: (view, size) => window.TokenMonitorPluginViews.navigationIcon(document, view, size),
      moduleView: pluginLimitMetadata,
      moduleMark: (id, size) => { const module = pluginLimitMetadata(id); return module ? window.TokenMonitorPluginViews.navigationIcon(document, module, size) : null; },
      pluginLabel: (ref) => (state.pluginCatalog?.plugins || [])
        .flatMap((plugin) => plugin.views || []).find((view) => view.ref === ref)?.title || ref,
      save: (patch) => saveSettings(patch),
      providerLabel: (id) => pluginLimitMetadata(id)?.label || desktopLimitProviders().find(provider => provider.id === id)?.label || id,
      providerColor: (id) => limitProviderColor(id),
      windowLabel: (record, quotaWindow) => record?.provider === 'codex' && quotaWindow.additional === true
        ? limitWindowsView.codexAdditionalWindowLabel(
          quotaWindow,
          (record.windows || []).filter((entry) => entry?.additional === true)
        )
        : limitWindowsView.providerWindowLabel(record, quotaWindow, 'Quota'),
      hasProviderMark: (id) => limitMarksWithIcon.has(id),
      // Offer every enabled provider in the user's limits order, including those
      // without quota data. Keep the ordering rule here rather than in the composer.
      enabledLimitProviders: () => limitProviderOrderApi
        .orderedLimitProviders(desktopLimitProviders(), state.settings?.limitProviderOrder)
        .filter(({ id }) => enabledLimitProviderSet().has(id))
        .map(({ id }) => id),
      isWindowHidden: (providerId, quotaWindow) => limitUsageItemsApi.isLimitWindowHidden(
        state.settings?.limitProviderHiddenItems, providerId, quotaWindow
      ),
      maskEmail: (email) => (state.settings?.maskLimitAccountEmails === true
        ? accountIdentityApi.maskEmailAddress(email)
        : String(email || '')),
      mimoProductLabel,
      limitAccountTitle,
      createRowDrag: (config) => rowDragControllerApi.createRowDragController({
        dragSort: verticalDragSortApi,
        getScrollPanel: () => els.settingsPanel,
        preserveScroll: preserveSettingsPanelScroll,
        ...config
      })
    })
    : null;
}
const edgeDockComposer = createDockItemsComposer(els.edgeDockComposer, 'edgeDockItems');
const notchItemsComposer = createDockItemsComposer(els.notchItemsComposer, 'notchItems');

els.notchSummaryInput?.addEventListener('change', () => {
  void saveSettings({ notchSummaryEnabled: els.notchSummaryInput.checked });
});
els.notchWarnColorsInput?.addEventListener('change', () => {
  void saveSettings({ notchWarnColors: els.notchWarnColorsInput.checked });
});
els.notchHideSummaryInFullScreenInput?.addEventListener('change', () => {
  void saveSettings({ notchHideSummaryInFullScreen: els.notchHideSummaryInFullScreenInput.checked });
});
for (const input of els.notchHoverActionInputs) {
  input.addEventListener('change', () => {
    if (!input.checked) return;
    state.settings.notchHoverAction = input.value;
    syncNotchHoverControls();
    void saveSettings({ notchHoverAction: input.value });
  });
}
els.notchProgressiveBlurInput?.addEventListener('change', () => {
  void saveSettings({ notchProgressiveBlur: els.notchProgressiveBlurInput.checked });
});
els.notchHoverDelayInput?.addEventListener('input', () => syncNotchHoverDelayValue());
els.resetNotchHoverDelayButton?.addEventListener('click', () => {
  if (!els.notchHoverDelayInput) return;
  els.notchHoverDelayInput.value = String(NOTCH_HOVER_DELAY_DEFAULT_MS);
  syncNotchHoverDelayValue();
  void saveSettings({ notchHoverDelay: NOTCH_HOVER_DELAY_DEFAULT_MS });
});
els.notchHoverDelayInput?.addEventListener('change', () => {
  void saveSettings({ notchHoverDelay: Number(els.notchHoverDelayInput.value) });
});
els.notchSwipeGesturesInput?.addEventListener('change', () => {
  void saveSettings({ notchSwipeGestures: els.notchSwipeGesturesInput.checked });
});
els.notchRunningIndicatorInput?.addEventListener('change', () => {
  void saveSettings({ notchRunningIndicatorEnabled: els.notchRunningIndicatorInput.checked });
});

els.notchInput?.addEventListener('change', () => {
  state.settings.notchEnabled = els.notchInput.checked;
  syncDockControls();
  refreshTrayComposers();
  void saveSettings({ notchEnabled: els.notchInput.checked });
});
for (const input of els.notchShapeInputs) {
  input.addEventListener('change', () => {
    if (input.checked) void saveSettings({ notchShape: input.value });
  });
}
els.notchStyleInput?.addEventListener('change', () => {
  void saveSettings({ notchStyle: els.notchStyleInput.value });
});
els.notchSummaryModeInput?.addEventListener('change', () => {
  state.settings.notchSummaryMode = els.notchSummaryModeInput.value;
  syncNotchSummaryMode();
  refreshTrayComposers();
  void saveSettings({ notchSummaryMode: els.notchSummaryModeInput.value });
});

els.edgeDockInput?.addEventListener('change', () => {
  state.settings.edgeDockEnabled = els.edgeDockInput.checked;
  syncDockControls();
  void saveSettings({ edgeDockEnabled: els.edgeDockInput.checked });
});
els.edgeDockAllDisplaysInput?.addEventListener('change', () => {
  void saveSettings({ edgeDockAllDisplays: els.edgeDockAllDisplaysInput.checked });
});
for (const input of els.edgeDockSideInputs || []) {
  input.addEventListener('change', () => {
    if (input.checked) void saveSettings({ edgeDockSide: input.value });
  });
}
els.edgeDockWarnColorsInput?.addEventListener('change', () => {
  void saveSettings({ edgeDockWarnColors: els.edgeDockWarnColorsInput.checked });
});
els.edgeDockHistoryOpenModeInput?.addEventListener('change', () => {
  void saveSettings({ edgeDockHistoryOpenMode: els.edgeDockHistoryOpenModeInput.value });
});
els.edgeDockRunningIndicatorInput?.addEventListener('change', () => {
  void saveSettings({ edgeDockRunningIndicatorEnabled: els.edgeDockRunningIndicatorInput.checked });
});
els.edgeDockMacBackdropInput?.addEventListener('change', () => {
  void saveSettings({ edgeDockMacBackdrop: macBackdropApi.normalizeEdgeDockBackdropMode(els.edgeDockMacBackdropInput.value) });
});
els.edgeDockWindowsBackdropInput?.addEventListener('change', () => {
  void saveSettings({ edgeDockWindowsBackdrop: windowsBackdropApi.normalizeWindowsDockBackdropMode(els.edgeDockWindowsBackdropInput.value) });
});
els.notchHapticInput?.addEventListener('change', () => {
  void saveSettings({ notchHaptic: els.notchHapticInput.checked });
});
els.edgeDockHapticInput?.addEventListener('change', () => {
  void saveSettings({ edgeDockHaptic: els.edgeDockHapticInput.checked });
});
for (const input of els.edgeDockModeInputs || []) {
  input.addEventListener('change', () => {
    if (input.checked) void saveSettings({ edgeDockMode: input.value });
  });
}
for (const input of els.edgeDockTriggerRangeInputs || []) {
  input.addEventListener('change', () => {
    if (input.checked) void saveSettings({ edgeDockTriggerRange: input.value });
  });
}
for (const surface of ['edgeDock', 'edgeDockBubble', 'notch']) {
  for (const input of els[`${surface}SizeInputs`] || []) {
    input.addEventListener('change', () => {
      if (!input.checked) return;
      els[`${surface}CustomScaleRow`]?.classList.toggle('hidden', input.value !== 'custom');
      void saveSettings({ [`${surface}Size`]: input.value });
    });
  }
  // Like the Zoom slider: the dock previews each step while the slider is dragged
  // and the size is saved on release, since a save redraws the settings form.
  els[`${surface}CustomScaleInput`]?.addEventListener('input', () => {
    syncSliderRow(els[`${surface}CustomScaleInput`]);
    window.tokenMonitor.previewAppearance?.({ [`${surface}CustomScale`]: Number(els[`${surface}CustomScaleInput`].value) / 100 }).catch(() => {});
  });
  els[`${surface}CustomScaleInput`]?.addEventListener('change', () => {
    void saveSettings({ [`${surface}CustomScale`]: Number(els[`${surface}CustomScaleInput`].value) / 100 });
  });
}

for (const input of els.floatingBubbleTriggerInputs || []) {
  input.addEventListener('change', () => {
    if (input.checked) void saveSettings({ floatingBubbleTrigger: input.value });
  });
}
els.floatingBubbleContentInput?.addEventListener('change', async () => {
  state.settings.floatingBubbleContent = els.floatingBubbleContentInput.value;
  refreshTrayComposers();
  await saveSettings({ floatingBubbleContent: els.floatingBubbleContentInput.value });
  renderFloatingBubbleContent();
});
els.showTrayIconInput?.addEventListener('change', () => {
  const showTrayIcon = els.showTrayIconInput.checked;
  state.settings.showTrayIcon = showTrayIcon;
  els.trayModeInput.disabled = !showTrayIcon;
  if (!showTrayIcon) els.trayModeInput.checked = false;
  els.trayContentInput.disabled = false;
  els.showTrayProviderBadgeInput.disabled = false;
  els.trayIconOptions?.classList.toggle('hidden', !showTrayIcon);
  els.trayOptions?.classList.toggle('hidden', !showTrayIcon || !els.trayModeInput.checked);
  if (!showTrayIcon) state.settings.hideAppIcon = false;
  syncHideAppIconControl(showTrayIcon, els.trayModeInput.checked);
  refreshTrayComposers();
  saveSettings({
    showTrayIcon,
    trayMode: showTrayIcon ? els.trayModeInput.checked : false,
    hideAppIcon: showTrayIcon ? Boolean(state.settings.hideAppIcon) : false
  });
});
els.trayModeInput.addEventListener('change', () => {
  els.trayOptions?.classList.toggle('hidden', !els.showTrayIconInput?.checked || !els.trayModeInput.checked);
  syncHideAppIconControl(els.showTrayIconInput?.checked !== false, els.trayModeInput.checked);
  saveSettings({ trayMode: els.trayModeInput.checked });
});
els.hideAppIconInput?.addEventListener('change', () => {
  state.settings.hideAppIcon = els.hideAppIconInput.checked;
  els.hideAppIconOptions?.classList.toggle('hidden', !els.hideAppIconInput.checked);
  saveSettings({ hideAppIcon: els.hideAppIconInput.checked });
});
els.trayContentInput.addEventListener('change', () => {
  state.settings.trayContent = els.trayContentInput.value;
  refreshTrayComposers();
  saveSettings({ trayContent: els.trayContentInput.value });
});
els.showTrayProviderBadgeInput.addEventListener('change', () => {
  state.settings.showTrayProviderBadge = els.showTrayProviderBadgeInput.checked;
  void maybeUpdateBarsIcon();
  saveSettings({ showTrayProviderBadge: els.showTrayProviderBadgeInput.checked });
});
els.windowToggleShortcutValue?.addEventListener('click', startWindowShortcutRecording);
els.windowToggleShortcutClearButton?.addEventListener('click', () => setWindowToggleShortcut('').catch(() => {}));
els.startAtLoginInput?.addEventListener('change', () => saveSettings({ startAtLogin: els.startAtLoginInput.checked }));
els.replayOnboardingButton?.addEventListener('click', () => {
  void window.tokenMonitor.replayOnboarding?.();
});
els.automaticAppUpdatesInput?.addEventListener('change', () => saveSettings({ automaticAppUpdates: els.automaticAppUpdatesInput.checked }));
els.proxyUrlInput?.addEventListener('input', () => markNetworkProxyDraft('proxyUrl'));
els.proxyUrlInput?.addEventListener('change', () => saveNetworkProxySetting('proxyUrl'));
els.noProxyInput?.addEventListener('input', () => markNetworkProxyDraft('noProxy'));
els.noProxyInput?.addEventListener('change', () => saveNetworkProxySetting('noProxy'));
els.glassInput.addEventListener('change', saveAppearanceFromControls);
els.blurInput.addEventListener('change', saveAppearanceFromControls);
els.backgroundImageOpacityInput?.addEventListener('change', saveAppearanceFromControls);
els.zoomInput.addEventListener('change', saveAppearanceFromControls);
els.resetZoomButton.addEventListener('click', async () => {
  els.zoomInput.value = String(Math.round(defaultAppearance.zoomFactor * 100));
  syncSliderRow(els.zoomInput);
  await saveSettings({ zoomFactor: defaultAppearance.zoomFactor });
});
els.openConfigButton.addEventListener('click', () => window.tokenMonitor.openUserData());
els.openTokscaleLinkButton?.addEventListener('click', () => window.tokenMonitor.openExternal?.('https://github.com/junhoyeo/tokscale'));
els.openRepositoryButton?.addEventListener('click', () => {
  celebrateAboutStar();
  window.tokenMonitor.openExternal?.(TOKEN_MONITOR_REPOSITORY_URL);
});
els.openWebsiteButton?.addEventListener('click', () => window.tokenMonitor.openExternal?.(TOKEN_MONITOR_WEBSITE_URL));
els.reportIssueButton?.addEventListener('click', () => window.tokenMonitor.openExternal?.(TOKEN_MONITOR_ISSUES_URL));
els.refreshButton.addEventListener('click', () => {
  refreshStats({ force: true, feedback: true });
});
els.minButton.addEventListener('click', (event) => {
  if (event.detail > 0) els.minButton.blur();
  window.tokenMonitor.minimize();
});
els.closeButton.addEventListener('click', (event) => {
  if (event.detail > 0) els.closeButton.blur();
  window.tokenMonitor.close();
});
els.floatingBubbleTab.addEventListener('pointerdown', handleFloatingBubblePointerDown);
els.floatingBubbleTab.addEventListener('pointermove', handleFloatingBubblePointerMove);
els.floatingBubbleTab.addEventListener('pointerup', handleFloatingBubblePointerUp);
els.floatingBubbleTab.addEventListener('pointercancel', (event) => { finishFloatingBubbleDrag(event.pointerId); });
els.floatingBubbleTab.addEventListener('mouseenter', handleFloatingBubbleHoverEnter);
els.floatingBubbleTab.addEventListener('mouseleave', handleFloatingBubbleHoverLeave);
document.documentElement.addEventListener('mouseleave', handleDocumentHoverLeave);
document.documentElement.addEventListener('mouseenter', clearHoverCollapseTimer);
els.floatingBubbleTab.addEventListener('keydown', (event) => {
  if (event.key !== 'Enter' && event.key !== ' ') return;
  event.preventDefault();
  window.tokenMonitor.expandFloatingBubble?.();
});

async function runAppUpdateAction() {
  const mode = appUpdatePresentationApi.appUpdateActionMode(state.appUpdate);
  if (mode === 'install') {
    state.appUpdate = await window.tokenMonitor.installAppUpdate();
  } else if (mode === 'download') {
    state.appUpdate = await window.tokenMonitor.downloadAppUpdate();
  } else if (mode === 'release') {
    const latest = state.appUpdate?.latest;
    if (!latest?.htmlUrl) return;
    await window.tokenMonitor.openExternal(latest.htmlUrl);
  } else {
    return;
  }
  renderAppUpdatePill();
  renderSettingsAppUpdateRow();
}

els.appUpdatePillAction.addEventListener('click', async () => {
  // While a download or install is under way the press shows its progress.
  if (els.appUpdatePillAction.getAttribute('aria-disabled') === 'true') {
    showAppUpdatePopover();
    return;
  }
  if (appUpdatePresentationApi.appUpdateActionMode(state.appUpdate) === 'release') hideAppUpdatePopover();
  await runAppUpdateAction();
});

for (const target of [els.appUpdatePillAction, els.appUpdatePopover]) {
  target.addEventListener('pointerenter', (event) => {
    if (event.pointerType === 'touch') return;
    if (target === els.appUpdatePopover || els.appUpdatePopover.matches(':popover-open')) clearAppUpdateCardTimers();
    else scheduleAppUpdatePopoverOpen();
  });
  target.addEventListener('pointerleave', (event) => {
    if (event.pointerType === 'touch') return;
    scheduleAppUpdatePopoverClose();
  });
}

// Keyboard users get the card on focus, the same moment pointer users get it on
// hover, and Tab then moves into it rather than past it.
els.appUpdatePillAction.addEventListener('focus', () => {
  if (suppressAppUpdateCardFocusOpen) {
    suppressAppUpdateCardFocusOpen = false;
    return;
  }
  if (els.appUpdatePillAction.matches(':focus-visible')) showAppUpdatePopover();
});
els.appUpdatePillAction.addEventListener('keydown', (event) => {
  if (event.key !== 'Tab' || event.shiftKey || !els.appUpdatePopover.matches(':popover-open')) return;
  // Dismiss while it is offered; otherwise the notes body, which is a focusable
  // scroller. A generic button search lands on a release link deep in the notes,
  // or finds nothing at all once Dismiss is hidden during an install.
  const dismiss = els.appUpdatePopoverDismiss.classList.contains('hidden') || els.appUpdatePopoverDismiss.disabled
    ? null
    : els.appUpdatePopoverDismiss;
  const target = dismiss || (els.appUpdatePopoverBody.classList.contains('hidden') ? null : els.appUpdatePopoverBody);
  if (!target) return;
  event.preventDefault();
  target.focus();
});
for (const target of [els.appUpdatePillAction, els.appUpdatePopover]) {
  target.addEventListener('focusout', (event) => {
    const next = event.relatedTarget;
    if (next && (els.appUpdatePopover.contains(next) || next === els.appUpdatePillAction)) return;
    if (els.appUpdatePopover.matches(':hover') || els.appUpdatePillAction.matches(':hover')) return;
    hideAppUpdatePopover();
  });
}

// A manual popover, so a press on the button is not also a light dismiss: the
// card stays up to show the download it just started. Outside presses and Escape
// are handled here instead.
document.addEventListener('pointerdown', (event) => {
  if (!els.appUpdatePopover.matches(':popover-open')) return;
  if (els.appUpdatePopover.contains(event.target) || els.appUpdatePill.contains(event.target)) return;
  hideAppUpdatePopover();
}, true);
document.addEventListener('keydown', (event) => {
  if (event.key !== 'Escape' || !els.appUpdatePopover.matches(':popover-open')) return;
  hideAppUpdatePopover();
});

els.appUpdatePopover.addEventListener('toggle', (event) => {
  const open = event.newState === 'open';
  if (els.appUpdatePillAction.hasAttribute('aria-haspopup')) {
    els.appUpdatePillAction.setAttribute('aria-expanded', String(open));
  }
});

els.appUpdatePopoverDismiss.addEventListener('click', async () => {
  const version = state.appUpdate?.latest?.version;
  if (!version) return;
  hideAppUpdatePopover();
  state.appUpdate = await window.tokenMonitor.dismissAppUpdate(version);
  renderAppUpdatePill();
  renderSettingsAppUpdateRow();
});

for (const container of [els.appUpdatePopoverBody, els.appUpdateNotesBody]) {
  container.addEventListener('click', async (event) => {
    const link = event.target.closest('[data-release-url]');
    if (!link || !container.contains(link)) return;
    await window.tokenMonitor.openExternal(link.dataset.releaseUrl);
  });
}

window.addEventListener('resize', () => {
  if (els.appUpdatePopover.matches(':popover-open')) positionAppUpdatePopover();
});

els.appUpdateCheckButton.addEventListener('click', async () => {
  state.appUpdate = await window.tokenMonitor.checkAppUpdateNow();
  renderAppUpdatePill();
  renderSettingsAppUpdateRow();
});

els.appUpdateViewReleaseButton.addEventListener('click', async () => {
  await runAppUpdateAction();
});

window.tokenMonitor.onSettingsPush?.((next) => {
  if (!next) return;
  state.settingsPushRevision += 1;
  for (const key of Object.keys(appearancePreview)) {
    if (JSON.stringify(next[key]) !== JSON.stringify(state.settings?.[key])) delete appearancePreview[key];
  }
  setRendererSettings(next);
  void refreshAccountSlotPanels();
  syncPluginTrayDemand();
  applyEffectiveCurrencyRates();
  observeDisplayLiveTokenRates(state.stats);
  preserveSettingsPanelScroll(syncSettingsForm);
  if (isSettingsSurfaceVisible()) render(); else statsRenderScheduler.request();
  maybeUpdateBarsIcon();
});

window.tokenMonitor.codex?.onActiveAccount?.((account) => {
  if (!account) return;
  applyCodexOptimisticActiveAccount(account);
  renderHomeIfVisible();
  renderCodexAccounts();
  renderSettingsSummaries();
  maybeUpdateBarsIcon();
});

reducedMotionMedia?.addEventListener?.('change', () => {
  if (motionPreferenceApi.normalize(state.settings?.reduceMotion) !== 'system') return;
  applyReduceMotionPreference('system');
  if (els.liveTokenRateCard.matches(':popover-open')) renderLiveTokenRate();
});

// The main process sends tray navigation as soon as did-finish-load fires,
// which can be earlier than the asynchronous settings load above. Dispatching
// then would open the panel or switch views against the default state; keep the
// last request until init has applied the saved settings instead.
let pendingTrayOpen = null;

function dispatchTrayOpen(request) {
  if (request.kind === 'view') openViewFromTray(request.value);
  else openSettingsPanel(request.value);
}

function handleTrayOpenRequest(kind, value) {
  if (!initialSettingsApplied || !state.settings) {
    pendingTrayOpen = { kind, value };
    return;
  }
  dispatchTrayOpen({ kind, value });
}

function flushPendingTrayOpen() {
  if (!pendingTrayOpen) return;
  const request = pendingTrayOpen;
  pendingTrayOpen = null;
  dispatchTrayOpen(request);
}

window.tokenMonitor.onOpenSettings?.((section) => handleTrayOpenRequest('settings', section));
window.tokenMonitor.onOpenView?.((viewId, key) => {
  state.homeAccountKey = key || '';
  handleTrayOpenRequest('view', viewId);
});

window.tokenMonitor.onFloatingBubbleState?.((payload) => {
  applyFloatingBubbleState(payload);
});

window.tokenMonitor.onHubPush?.((payload) => {
  if (!payload?.info) return;
  state.hubInfo = payload.info;
  if (payload.info.icloud) state.icloudStatus = payload.info.icloud;
  const settingsVisible = isSettingsSurfaceVisible();
  // The first switch to Host mode generates the shared secret asynchronously
  // after settings:update has already returned, so mirror the freshly minted
  // value back into state + input — otherwise the Shared Secret field stays
  // blank and other devices can't pair until the user clicks Regenerate.
  if (payload.info.secret && payload.info.secret !== state.settings?.hubHostSecret) {
    state.settings = { ...state.settings, hubHostSecret: payload.info.secret };
    if (settingsVisible && els.hubSecretInput && state.settings.hubMode === 'host') {
      els.hubSecretInput.value = payload.info.secret;
    }
  }
  if (settingsVisible) renderHubStatus();
});

function renderConnectionStatus(surface = visibleStatsSurface()) {
  if (surface !== 'main') return;
  setLiveDot(state.streamConnected);
  setStatus(statusTextFor(state.mode, state.streamConnected));
  if (isSettingsSurfaceVisible()) renderSyncPanel();
}

function renderStatsUpdate() {
  const surface = visibleStatsSurface();
  renderConnectionStatus(surface);
  if (surface === 'bubble') {
    renderFloatingBubbleContent();
    signalContentReady();
    return;
  }
  if (surface !== 'main') return;
  render();
  if (!isSettingsSurfaceVisible()) return;
  preserveSettingsPanelScroll(() => {
    refreshAccountOwnerReadings();
    renderSettingsSummaries();
    renderLimitProviderCheckboxes();
    renderToolPreferences();
    renderWslPanel();
    renderExternalProviderStatus('volcengine');
    renderExternalProviderStatus('kimi');
    for (const form of state.settings?.limitAccountForms || []) {
      if (limitProviderAccountGroup(form.id)) renderExternalProviderStatus(form.id);
    }
  });
  signalContentReady();
}

const statsRenderScheduler = statsRenderSchedulerApi.createStatsRenderScheduler({
  isHidden: isRendererWindowHidden,
  render: renderStatsUpdate
});
function handleWindowVisibilityChange() {
  syncPluginLimitsDemand();
  syncPluginTrayDemand();
  pluginViewHost?.refreshDemand();
  if (els.syncPanelSignal) els.syncPanelSignal.dataset.windowHidden = String(isRendererWindowHidden());
  if (!statsRenderScheduler.visibilityChanged()) return;
  if (isRendererWindowHidden()) cancelTokenRateBoost();
  else applyFloatingBubbleState(state.floatingBubble, { renderContent: false });
  if (!isRendererWindowHidden() && state.settings?.hubMode === 'client' && hubBuildStatusRefreshDue()) {
    void refreshHubBuildStatus();
  }
  const settingsVisible = isSettingsSurfaceVisible();
  if (settingsDomSyncPending || (settingsVisible && !isNativeWindowTransfer())) syncSettingsForm();
  statsRenderScheduler.flush();
  if (liveTokenRateRenderPending && !isRendererWindowHidden()) renderLiveTokenRate();
  if (settingsVisible) {
    renderConnectionStatus();
    // syncSettingsForm() is not a stats render, so a window revealed straight
    // into Settings still needs to report that its visible content has painted.
    signalContentReady();
  }
}
document.addEventListener('visibilitychange', handleWindowVisibilityChange);
const windowActivationFocus = window.TokenMonitorWindowActivationFocus.create({ document, shell: els.shell, header: document.querySelector('.titlebar') });
window.tokenMonitor.onWindowVisibilityPush?.((visible) => {
  if (!visible) windowActivationFocus.cancel();
  state.windowVisible = visible;
  handleWindowVisibilityChange();
});
window.tokenMonitor.onWindowSummoned(() => windowActivationFocus.summon());
window.tokenMonitor.onWindowSummonCancelled(() => windowActivationFocus.cancel());

window.tokenMonitor.onLiveTokenRatePush?.((reading) => {
  widgetLiveRate = reading;
  renderLiveTokenRate();
});
window.tokenMonitor.onStatsPush?.((payload) => {
  if (!payload) return;
  const wasStreamConnected = state.streamConnected;
  let incomingStats = null;
  if (payload.event === 'status') {
    state.streamConnected = Boolean(payload.data?.connected);
    if (payload.data?.mode) state.mode = payload.data.mode;
    if (payload.data?.icloud) state.icloudStatus = payload.data.icloud;
    state.streamFailure = state.streamConnected ? null : (payload.data?.reason ? { reason: payload.data.reason, detail: payload.data.detail ?? null } : state.streamFailure);
  } else {
    if (payload.data?.stats) {
      incomingStats = payload.data.stats;
      state.statsDeltaResyncPending = null;
    } else if (payload.data?.statsDelta) {
      incomingStats = window.TokenMonitorStatsDelta?.applyStatsDelta(state.stats, payload.data.statsDelta) || null;
      if (!incomingStats) {
        // Recover on the stats push channel, where a full snapshot arrives
        // before any delta based on it. The invoke reply carries no stats.
        if (!state.statsDeltaResyncPending) {
          const request = window.tokenMonitor.getStats({ deltaResync: true }).catch(() => {});
          state.statsDeltaResyncPending = request;
          void request.finally(() => {
            if (state.statsDeltaResyncPending === request) state.statsDeltaResyncPending = null;
          });
        }
        return;
      }
    } else {
      return;
    }
    // Local overlays and adopted reads update data independently of the
    // Hub SSE transport. Preserve its current Offline/error state until a
    // real stream status or remote stats event proves the connection changed.
    if (!['local', 'presentation', 'read'].includes(payload.data?.reason)) {
      state.streamConnected = true;
      state.streamFailure = null;
    }
    if (payload.data?.mode) state.mode = payload.data.mode;
    if (payload.data?.icloud) state.icloudStatus = payload.data.icloud;
    state.stats = incomingStats;
    observeDisplayLiveTokenRates(state.stats);
    if (typeof signalHibernateRevealIfReady === 'function') signalHibernateRevealIfReady();
    applyCodexActiveAccountFromStats();
  }
  if (payload.event === 'status') {
    if (isRendererWindowHidden()) statsRenderScheduler.request();
    else renderConnectionStatus();
  }
  if (!wasStreamConnected && state.streamConnected && state.settings?.hubMode === 'client') {
    void refreshHubBuildStatus();
    void syncContentForm?.refresh();
  }
  if (incomingStats) {
    statsRenderScheduler.request();
    maybeUpdateBarsIcon({ coalesceLiveRate: true });
  }
  restartTimer();
});

function pickWorstProvider(stats) {
  return window.TokenMonitorTrayText.pickWorstLimitProvider(stats);
}

function pickWorstSessionProvider(stats) {
  return window.TokenMonitorTrayText.pickLimitProviderByKindPriority(stats, ['session', 'weekly']);
}

function pickWorstWeeklyProvider(stats) {
  return window.TokenMonitorTrayText.pickWorstLimitProvider(stats, { kind: 'weekly' });
}

function roundedRectPath(ctx, x, y, w, h, r) {
  const rr = Math.min(r, w / 2, h / 2);
  ctx.beginPath();
  ctx.moveTo(x + rr, y);
  ctx.arcTo(x + w, y, x + w, y + h, rr);
  ctx.arcTo(x + w, y + h, x, y + h, rr);
  ctx.arcTo(x, y + h, x, y, rr);
  ctx.arcTo(x, y, x + w, y, rr);
  ctx.closePath();
}

const trayProviderImages = {};
const trayProviderImageIds = new WeakMap();
const trayProviderImageOpticalSamples = new WeakMap();
const trayProviderIconsRequested = new Set();
let trayProviderIconsLoading = new Set();
const trayProviderIconDeliveryGuard = window.TokenMonitorTrayProviderIcons.createTrayProviderIconDeliveryGuard();
const trayComposers = {};
let customTrayClockTimer = null;

function providerImageOpticalSample(image) {
  const cached = trayProviderImageOpticalSamples.get(image);
  if (cached) return cached;

  const sampleSize = 128;
  const canvas = document.createElement('canvas');
  canvas.width = sampleSize;
  canvas.height = sampleSize;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  ctx.drawImage(image, 0, 0, sampleSize, sampleSize);

  let bounds = { x: 0, y: 0, width: sampleSize, height: sampleSize };
  // Whether the mark is drawn in one flat ink, i.e. authored `fill="currentColor"`
  // and meant to be re-inked, as opposed to brand artwork that must be left alone.
  // The rule itself lives in isFlatInkPixels so it can be tested against pixels
  // directly; pixels we cannot read back (a future non-local image) leave it
  // false, which means untinted.
  let flatInk = false;
  try {
    const pixels = ctx.getImageData(0, 0, sampleSize, sampleSize).data;
    flatInk = window.TokenMonitorTrayProviderIcons.isFlatInkPixels(pixels);
    let minX = sampleSize;
    let minY = sampleSize;
    let maxX = -1;
    let maxY = -1;
    for (let y = 0; y < sampleSize; y += 1) {
      for (let x = 0; x < sampleSize; x += 1) {
        if (pixels[(y * sampleSize + x) * 4 + 3] <= 12) continue;
        minX = Math.min(minX, x);
        minY = Math.min(minY, y);
        maxX = Math.max(maxX, x);
        maxY = Math.max(maxY, y);
      }
    }
    if (maxX >= minX && maxY >= minY) {
      bounds = {
        x: minX,
        y: minY,
        width: maxX - minX + 1,
        height: maxY - minY + 1
      };
    }
  } catch (_) {
    // Keep the original frame if a future non-local image cannot be inspected.
  }

  const sample = { canvas, bounds, flatInk };
  trayProviderImageOpticalSamples.set(image, sample);
  return sample;
}

function paintProviderImage(ctx, image, x, y, size, templateColor = '', optical = {}) {
  const {
    trayProviderOpticalLayout,
    trayProviderOpticalRatio
  } = window.TokenMonitorTrayProviderIcons;
  const sample = providerImageOpticalSample(image);
  const opticalRatio = trayProviderOpticalRatio(trayProviderImageIds.get(image), optical);
  const layout = trayProviderOpticalLayout(sample.bounds, size, opticalRatio);
  const maskSize = Math.max(1, Math.round(size));
  const mask = document.createElement('canvas');
  mask.width = maskSize;
  mask.height = maskSize;
  const maskCtx = mask.getContext('2d');
  maskCtx.drawImage(
    sample.canvas,
    sample.bounds.x,
    sample.bounds.y,
    sample.bounds.width,
    sample.bounds.height,
    layout.x,
    layout.y,
    layout.width,
    layout.height
  );
  if (templateColor) {
    maskCtx.globalCompositeOperation = 'source-in';
    maskCtx.fillStyle = templateColor;
    maskCtx.fillRect(0, 0, maskSize, maskSize);
  }
  ctx.drawImage(mask, x, y, size, size);
}

// Which ink a provider mark is drawn in. An explicit colour always wins — the
// menubar previews and the floating bubble pass their own, and the bubble
// deliberately passes none to keep the artwork in colour. `trayInk` is set only
// by the two paths that hand a bitmap to the system tray, where a monochrome
// mark has to be re-inked for a dark taskbar (see trayProviderGlyphInk).
function trayGlyphInk(options, image) {
  if (options?.templateIconColor) return options.templateIconColor;
  if (options?.trayInk !== true || !image) return '';
  return window.TokenMonitorTrayText.trayProviderGlyphInk(
    state.appInfo?.platform,
    state.systemDarkUi,
    providerImageOpticalSample(image).flatInk
  );
}

function drawProviderImage(ctx, image, x, y, size, contrastHalo = false, templateColor = '', optical = {}) {
  if (contrastHalo) {
    const lightSurface = themePresetsApi.isLightHex(resolvedThemeColor('bg'));
    ctx.save();
    ctx.shadowColor = lightSurface ? 'rgba(0, 0, 0, 0.58)' : 'rgba(255, 255, 255, 0.82)';
    ctx.shadowBlur = Math.max(2, Math.round(size * 0.1));
    paintProviderImage(ctx, image, x, y, size, templateColor, optical);
    ctx.restore();
  }
  paintProviderImage(ctx, image, x, y, size, templateColor, optical);
}

function renderBarsIcon(stats, height = 44, picker = pickWorstProvider, colors = {}, options = {}) {
  const trackColor = colors.track || 'rgba(0, 0, 0, 0.32)';
  const fillColor = colors.fill || 'rgba(0, 0, 0, 1)';
  const selection = picker(stats);
  if (!selection) return null;
  const { providerRecord } = selection;
  const providerImage = trayProviderImages[providerRecord.provider];
  const { trayBarFillWidth, trayBarsLayout } = window.TokenMonitorTrayBars;
  const layout = trayBarsLayout(height);

  const canvas = document.createElement('canvas');
  canvas.width = layout.width;
  canvas.height = layout.height;
  const ctx = canvas.getContext('2d');
  ctx.clearRect(0, 0, layout.width, layout.height);

  if (providerImage) {
    drawProviderImage(
      ctx,
      providerImage,
      layout.padX,
      layout.iconY,
      layout.iconSize,
      options.providerContrastHalo === true,
      trayGlyphInk(options, providerImage)
    );
  }

  function drawBar(y, percent) {
    roundedRectPath(ctx, layout.barsX, y, layout.barsWidth, layout.barHeight, layout.radius);
    ctx.fillStyle = trackColor;
    ctx.fill();
    const fillW = trayBarFillWidth(limitFillPercent(percent, undefined, Boolean(state.settings?.showLimitUsed)), layout.barsWidth);
    if (!fillW) return;
    // Clip-to-track + flat fillRect: a rounded rect's tiny corners get lost when the icon is downscaled into the menubar.
    ctx.save();
    roundedRectPath(ctx, layout.barsX, y, layout.barsWidth, layout.barHeight, layout.radius);
    ctx.clip();
    ctx.fillStyle = fillColor;
    ctx.fillRect(layout.barsX, y, fillW, layout.barHeight);
    ctx.restore();
  }

  // Read the selection's resolved percentages, not the raw windows: a balance
  // window carries no wire percentage and would draw an empty (exhausted) bar.
  drawBar(layout.barsStartY, selection.primaryPercent);
  drawBar(layout.barsStartY + layout.barHeight + layout.barGap, selection.secondaryPercent);
  return canvas.toDataURL('image/png');
}

function pickConfiguredSessionProviders(stats, configOrder) {
  return window.TokenMonitorTrayText.pickConfiguredLimitProviders(stats, {
    limitProviderOrder: configOrder,
    limitProviders: configOrder,
    showLimitUsed: Boolean(state.settings?.showLimitUsed)
  });
}

function renderAllSessionsIcon(stats, height = 44, configOrder, colors = {}, options = {}) {
  const trackColor = colors.track || 'rgba(0, 0, 0, 0.32)';
  const fillColor = colors.fill || 'rgba(0, 0, 0, 1)';
  const picks = pickConfiguredSessionProviders(stats, configOrder);
  if (picks.length === 0) return null;
  // With one tool, preserve its canonical pair; a lone weekly/billing window is
  // promoted to the top lane and the lower lane remains an empty track.
  if (picks.length === 1) return renderBarsIcon(stats, height, () => picks[0], colors, options);

  const { trayBarFillWidth, trayBarsLayout } = window.TokenMonitorTrayBars;
  const layout = trayBarsLayout(height, { contentOnly: true });
  const canvas = document.createElement('canvas');
  canvas.width = layout.width;
  canvas.height = layout.height;
  const ctx = canvas.getContext('2d');
  ctx.clearRect(0, 0, layout.width, layout.height);

  // No per-row icons — order in the dropdown identifies which row is which tool.
  // Keep the canvas to just the bars, so the tray does not reserve a blank icon area.
  function drawBar(y, percent) {
    roundedRectPath(ctx, layout.barsX, y, layout.barsWidth, layout.barHeight, layout.radius);
    ctx.fillStyle = trackColor;
    ctx.fill();
    const fillW = trayBarFillWidth(limitFillPercent(percent, undefined, Boolean(state.settings?.showLimitUsed)), layout.barsWidth);
    if (!fillW) return;
    ctx.save();
    roundedRectPath(ctx, layout.barsX, y, layout.barsWidth, layout.barHeight, layout.radius);
    ctx.clip();
    ctx.fillStyle = fillColor;
    ctx.fillRect(layout.barsX, y, fillW, layout.barHeight);
    ctx.restore();
  }

  // The picker's resolved remaining percentage, not the raw window: drawBar
  // applies the used-mode flip itself, and a balance window has no wire
  // percentage to read.
  drawBar(layout.barsStartY, picks[0].remaining);
  drawBar(layout.barsStartY + layout.barHeight + layout.barGap, picks[1].remaining);
  return canvas.toDataURL('image/png');
}

function renderLimitSessionsIcon(stats, height = 44, configOrder, colors = {}, options = {}) {
  const picks = pickConfiguredSessionProviders(stats, configOrder);
  if (picks.length === 0) return null;

  const textColor = colors.text || colors.fill || 'rgba(0, 0, 0, 1)';
  const { trayBarsLayout } = window.TokenMonitorTrayBars;
  const layout = trayBarsLayout(height);
  const iconSize = layout.iconSize;
  const gap = Math.max(3, Math.round(height * 0.1));
  const separator = ' · ';
  const padX = options.contentOnly === true ? 0 : layout.padX;
  const fontSize = Math.round(height * 0.68);
  const font = `500 ${fontSize}px -apple-system, BlinkMacSystemFont, "SF Pro Text", sans-serif`;

  const measureCanvas = document.createElement('canvas');
  const measureCtx = measureCanvas.getContext('2d');
  measureCtx.font = font;
  // `percent` / `secondaryPercent` are already mode-adjusted by the picker and
  // handle balance windows, which carry no wire percentage of their own.
  const visiblePicks = picks.length === 1
    ? [{
        ...picks[0],
        text: [picks[0].percent, picks[0].secondaryPercent]
          .filter((percent) => percent !== null && percent !== undefined)
          .map((percent) => formatPercent(percent))
          .join(separator)
      }]
    : picks.map((pick) => ({
        ...pick,
        text: formatPercent(pick.percent)
      }));
  const entries = visiblePicks.map((pick) => {
    const text = pick.text;
    const image = trayProviderImages[pick.providerRecord.provider];
    const textWidth = Math.ceil(measureCtx.measureText(text).width);
    const iconWidth = image ? iconSize + gap : 0;
    return { pick, text, image, width: iconWidth + textWidth };
  }).filter((entry) => entry.text);
  if (entries.length === 0) return null;

  const separatorWidth = Math.ceil(measureCtx.measureText(separator).width);
  const width = Math.ceil(
    padX * 2 +
    entries.reduce((sum, entry) => sum + entry.width, 0) +
    separatorWidth * Math.max(0, entries.length - 1)
  );
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, width);
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  ctx.clearRect(0, 0, canvas.width, canvas.height);
  ctx.font = font;
  ctx.textBaseline = 'middle';
  ctx.fillStyle = textColor;

  let x = padX;
  const centerY = height / 2;
  entries.forEach((entry, index) => {
    if (entry.image) {
      drawProviderImage(ctx, entry.image, x, layout.iconY, iconSize,
        options.providerContrastHalo === true,
        trayGlyphInk(options, entry.image)
      );
      x += iconSize + gap;
    }
    ctx.fillText(entry.text, x, centerY + 1);
    x += Math.ceil(ctx.measureText(entry.text).width);
    if (index < entries.length - 1) {
      ctx.fillText(separator, x, centerY + 1);
      x += separatorWidth;
    }
  });
  return canvas.toDataURL('image/png');
}

function trayComposerSampleStats() {
  const resetSoon = new Date(Date.now() + 3 * 60 * 60 * 1000 + 7 * 60 * 1000).toISOString();
  const resetLater = new Date(Date.now() + 6 * 24 * 60 * 60 * 1000 + 2 * 60 * 60 * 1000).toISOString();
  return {
    periods: {
      today: { totalTokens: 1_240_000, costUsd: 12.34 },
      month: { totalTokens: 18_600_000, costUsd: 184.2 },
      allTime: { totalTokens: 225_437_666, costUsd: 1502.72 }
    },
    limits: {
      providers: [
        {
          provider: 'codex',
          status: 'ok',
          accountKey: 'preview-codex',
          accountEmail: 'you@example.com',
          sourceDetail: 'app',
          windows: [
            { kind: 'session', label: '', remainingPercent: 64, resetsAt: resetSoon },
            { kind: 'weekly', label: '', remainingPercent: 42, resetsAt: resetLater }
          ]
        },
        {
          provider: 'claude',
          status: 'ok',
          accountKey: 'preview-claude',
          accountEmail: 'work@example.com',
          sourceDetail: 'oauth',
          windows: [
            { kind: 'session', label: '', remainingPercent: 78, resetsAt: resetSoon },
            { kind: 'weekly', label: '', remainingPercent: 57, resetsAt: resetLater }
          ]
        }
      ]
    }
  };
}

function statsForTrayComposer() {
  const sample = trayComposerSampleStats();
  const liveProviders = desktopSurfaceStats()?.limits?.providers;
  return {
    ...sample,
    ...desktopSurfaceStats(),
    periods: {
      ...sample.periods,
      ...(desktopSurfaceStats()?.periods || {})
    },
    limits: Array.isArray(liveProviders) && liveProviders.some((provider) => provider?.status === 'ok' && !provider?.stale)
      ? desktopSurfaceStats().limits
      : sample.limits
  };
}

function drawTrayFallbackMark(ctx, value, x, y, size, color) {
  ctx.save();
  ctx.fillStyle = color;
  ctx.font = `600 ${Math.round(size * 0.46)}px -apple-system, BlinkMacSystemFont, "SF Pro Text", sans-serif`;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(value === 'app' ? 'Σ' : String(value || '?').slice(0, 1).toUpperCase(), x + size / 2, y + size / 2 + 1);
  ctx.restore();
}

function trayTextCanvasFont(item, fontSize, defaultWeight) {
  return window.TokenMonitorTrayTypography.font(item, fontSize, defaultWeight);
}

function trayTextHorizontalScale(item) {
  return window.TokenMonitorTrayTypography.horizontalScale(item);
}

function trayTextSpaceScale(item) {
  return window.TokenMonitorTrayTypography.spaceScale(item);
}

function trayTextRuns(ctx, text, item) {
  const spaceScale = trayTextSpaceScale(item);
  return (String(text).match(/\s+|\S+/g) || ['']).map((value) => {
    const blank = /^\s+$/.test(value);
    return {
      value,
      blank,
      width: ctx.measureText(value).width * (blank ? spaceScale : 1)
    };
  });
}

function measureTrayText(ctx, text, item, horizontalScale = 1) {
  return trayTextRuns(ctx, text, item)
    .reduce((width, run) => width + run.width, 0) * horizontalScale;
}

function drawTrayText(ctx, text, x, y, item, horizontalScale = 1) {
  const spaceScale = trayTextSpaceScale(item);
  if (spaceScale === 1 && horizontalScale === 1) {
    ctx.fillText(text, x, y);
    return;
  }

  const runs = trayTextRuns(ctx, text, item);
  const rawWidth = runs.reduce((width, run) => width + run.width, 0);
  const alignment = ctx.textAlign;
  const startX = alignment === 'right' || alignment === 'end'
    ? -rawWidth
    : alignment === 'center'
      ? -rawWidth / 2
      : 0;
  ctx.save();
  ctx.translate(x, y);
  ctx.scale(horizontalScale, 1);
  ctx.textAlign = 'left';
  let cursor = startX;
  for (const run of runs) {
    if (!run.blank) ctx.fillText(run.value, cursor, 0);
    cursor += run.width;
  }
  ctx.restore();
}

function drawCustomTrayProviderBadge(ctx, x, y, size, color) {
  const { trayProviderBadgeLayout } = window.TokenMonitorTrayProviderIcons;
  const layout = trayProviderBadgeLayout(size);
  const badgeX = x + layout.x;
  const badgeY = y + layout.y;
  const { badgeSize, radius, borderWidth } = layout;
  ctx.save();
  roundedRectPath(ctx, badgeX, badgeY, badgeSize, badgeSize, radius);
  ctx.fillStyle = color;
  ctx.fill();
  ctx.lineWidth = borderWidth;
  ctx.strokeStyle = color;
  ctx.stroke();

  // Custom tray images remain macOS template images. Cut the sigma out of the
  // badge alpha so the mark survives the menu-bar tint as negative space.
  const left = badgeX + badgeSize * 0.29;
  const right = badgeX + badgeSize * 0.72;
  const top = badgeY + badgeSize * 0.27;
  const middle = badgeY + badgeSize * 0.5;
  const bottom = badgeY + badgeSize * 0.73;
  ctx.globalCompositeOperation = 'destination-out';
  ctx.beginPath();
  ctx.moveTo(right, top);
  ctx.lineTo(left, top);
  ctx.lineTo(badgeX + badgeSize * 0.56, middle);
  ctx.lineTo(left, bottom);
  ctx.lineTo(right, bottom);
  ctx.lineWidth = Math.max(1, badgeSize * 0.13);
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  ctx.strokeStyle = '#000000';
  ctx.stroke();
  ctx.restore();
}

function drawCustomTrayProviderImage(ctx, img, provider, x, y, size, options = {}) {
  const showBadge = options.showProviderBadge === true && provider && provider !== 'app';
  const inset = showBadge ? Math.max(1, Math.round(size * 0.07)) : 0;
  const imageSize = size - inset * 2;
  drawProviderImage(
    ctx,
    img,
    x + inset,
    y + inset,
    imageSize,
    options.providerContrastHalo === true,
    trayGlyphInk(options, img)
  );
  if (showBadge) {
    drawCustomTrayProviderBadge(
      ctx,
      x,
      y,
      size,
      options.templateIconColor || options.textColor || '#000000'
    );
  }
}

function customTrayItemProvider(item) {
  if (item.type === 'icon') return item.provider || 'app';
  if ((item.type !== 'bars' && item.type !== 'stack') || item.icon === 'none') return null;
  if (item.icon === 'app') return 'app';
  return trayLayoutApi.preferredRowProvider(item.rows.slice(0, 2), item.icon === 'second' ? 1 : 0);
}

function renderCustomTrayItemCanvas(item, height = 44, colors = {}, options = {}) {
  const trackColor = colors.track || 'rgba(0, 0, 0, 0.32)';
  const fillColor = colors.fill || 'rgba(0, 0, 0, 1)';
  const textColor = colors.text || fillColor;
  const h = Math.max(16, Math.round(height));

  if (item.type === 'plugin') return renderPluginTrayItemCanvas(item, h, { trackColor, textColor });

  if (item.type === 'spacer') {
    const isDot = item.variant === 'dot';

    const canvas = document.createElement('canvas');
    canvas.width = window.TokenMonitorTrayTypography.spacerWidth(item, h);
    canvas.height = h;
    if (isDot) {
      const ctx = canvas.getContext('2d');
      ctx.fillStyle = textColor;
      ctx.beginPath();
      ctx.arc(canvas.width / 2, h / 2, Math.max(1, h * 0.055), 0, Math.PI * 2);
      ctx.fill();
    } else if (options.spacerGuide) {
      const ctx = canvas.getContext('2d');
      ctx.strokeStyle = trackColor;
      ctx.setLineDash([1, 2]);
      ctx.beginPath();
      ctx.moveTo(0.5, h * 0.2);
      ctx.lineTo(0.5, h * 0.8);
      ctx.moveTo(canvas.width - 0.5, h * 0.2);
      ctx.lineTo(canvas.width - 0.5, h * 0.8);
      ctx.stroke();
    }
    return canvas;
  }

  if (item.type === 'icon') {
    const canvas = document.createElement('canvas');
    canvas.width = h;
    canvas.height = h;
    const ctx = canvas.getContext('2d');
    const provider = customTrayItemProvider(item);
    const providerImage = trayProviderImages[provider];
    if (providerImage) {
      drawCustomTrayProviderImage(
        ctx,
        providerImage,
        provider,
        0,
        0,
        h,
        { ...options, textColor }
      );
    } else {
      drawTrayFallbackMark(ctx, provider, 0, 0, h, textColor);
    }
    return canvas;
  }

  if (item.type === 'bars') {
    const { trayBarFillWidth, trayBarsLayout } = window.TokenMonitorTrayBars;
    const showIcon = item.icon !== 'none';
    const barLayout = trayBarsLayout(h, { contentOnly: !showIcon });
    const canvas = document.createElement('canvas');
    canvas.width = barLayout.width;
    canvas.height = h;
    const ctx = canvas.getContext('2d');
    const rows = item.rows.length > 1 ? item.rows.slice(0, 2) : item.rows.slice(0, 1);
    const drawBar = (row, y) => {
      roundedRectPath(ctx, barLayout.barsX, y, barLayout.barsWidth, barLayout.barHeight, barLayout.radius);
      ctx.fillStyle = trackColor;
      ctx.fill();
      const fillWidth = trayBarFillWidth(row.percent, barLayout.barsWidth);
      if (!fillWidth) return;
      ctx.save();
      roundedRectPath(ctx, barLayout.barsX, y, barLayout.barsWidth, barLayout.barHeight, barLayout.radius);
      ctx.clip();
      ctx.fillStyle = fillColor;
      ctx.fillRect(barLayout.barsX, y, fillWidth, barLayout.barHeight);
      ctx.restore();
    };
    if (showIcon) {
      const provider = customTrayItemProvider(item);
      const providerImage = trayProviderImages[provider];
      if (providerImage) {
        drawCustomTrayProviderImage(
          ctx,
          providerImage,
          provider,
          barLayout.padX,
          barLayout.iconY,
          barLayout.iconSize,
          { ...options, textColor }
        );
      } else {
        drawTrayFallbackMark(ctx, provider || '?', barLayout.padX, barLayout.iconY, barLayout.iconSize, textColor);
      }
    }
    const ys = rows.length > 1
      ? [barLayout.barsStartY, barLayout.barsStartY + barLayout.barHeight + barLayout.barGap]
      : [Math.round((h - barLayout.barHeight) / 2)];
    rows.forEach((row, index) => {
      drawBar(row, ys[index]);
    });
    return canvas;
  }

  if (item.type === 'stack') {
    const rows = item.rows.slice(0, 2);
    const showIcon = item.icon !== 'none';
    const provider = customTrayItemProvider(item);
    const iconSize = h;
    const iconGap = window.TokenMonitorTrayTypography.iconGap(h);
    const fontSize = Math.max(8, Math.round(h * 0.43));
    const font = trayTextCanvasFont(item, fontSize, 600);
    const horizontalScale = trayTextHorizontalScale(item);
    const measure = document.createElement('canvas').getContext('2d');
    measure.font = font;
    const textWidth = Math.max(
      ...rows.map((row) => measureTrayText(measure, row.text || '--', item, horizontalScale)),
      1
    );
    const padX = Math.max(1, Math.round(h * 0.04));
    const canvas = document.createElement('canvas');
    canvas.width = Math.ceil(textWidth) + padX * 2 + (showIcon ? iconSize + iconGap : 0);
    canvas.height = h;
    const ctx = canvas.getContext('2d');
    const alignment = item.alignment === 'left' ? 'left' : 'right';
    let textX = alignment === 'right' ? canvas.width - padX : padX;
    if (showIcon) {
      const providerImage = trayProviderImages[provider];
      if (providerImage) {
        drawCustomTrayProviderImage(
          ctx,
          providerImage,
          provider,
          0,
          0,
          iconSize,
          { ...options, textColor }
        );
      } else {
        drawTrayFallbackMark(ctx, provider || '?', 0, 0, iconSize, textColor);
      }
      if (alignment === 'left') textX += iconSize + iconGap;
    }
    ctx.font = font;
    ctx.textBaseline = 'middle';
    ctx.textAlign = alignment;
    const textBaselineOffset = Math.max(1, Math.round(h * 0.025));
    rows.forEach((row, index) => {
      ctx.fillStyle = row.available === false ? trackColor : textColor;
      drawTrayText(
        ctx,
        row.text || '--',
        textX,
        h * (index === 0 ? 0.28 : 0.72) + textBaselineOffset,
        item,
        horizontalScale
      );
    });
    return canvas;
  }

  const text = item.text || '--';
  const fontSize = Math.round(h * 0.68);
  const font = trayTextCanvasFont(item, fontSize, 500);
  const horizontalScale = trayTextHorizontalScale(item);
  const measure = document.createElement('canvas').getContext('2d');
  measure.font = font;
  const padX = Math.max(1, Math.round(h * 0.04));
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.ceil(measureTrayText(measure, text, item, horizontalScale)) + padX * 2);
  canvas.height = h;
  const ctx = canvas.getContext('2d');
  ctx.font = font;
  ctx.textBaseline = 'middle';
  ctx.fillStyle = item.available === false ? trackColor : textColor;
  drawTrayText(ctx, text, padX, h / 2 + 1, item, horizontalScale);
  return canvas;
}

// Author drawing uses the App's bitmap composition; the OS still owns the menu.
function renderPluginTrayItemCanvas(item, h, { trackColor, textColor }) {
  const view = item.plugin;
  const canvas = document.createElement('canvas'); canvas.width = h; canvas.height = h;
  if (view?.entry && pluginViewHost?.renderTray(view, canvas, { height: h, textColor, trackColor })) return canvas;
  const size = Math.round(h * 0.7);
  pluginViewsApi.drawIcon(canvas.getContext('2d'), view?.icon || 'dot', {
    x: (h - size) / 2, y: (h - size) / 2, size, color: textColor
  });
  return canvas;
}

function renderCustomTrayLayout(stats, layout, height = 44, colors = {}, options = {}) {
  const codexProviders = (stats?.limits?.providers || []).filter((provider) => provider?.provider === 'codex');
  const selectedCodexKey = String(state.codexActiveAccount?.accountKey || '').trim();
  const detectedCodexKey = String(localLiveCodexProvider()?.accountKey || '').trim();
  const activeCodexKey = [selectedCodexKey, detectedCodexKey].find((accountKey) => (
    accountKey && codexProviders.some((provider) => provider.accountKey === accountKey)
  )) || '';
  const resolved = trayLayoutApi.resolveTrayLayout(layout, stats, {
    currency: currentCurrency(),
    ...compactTokenDisplayOptions(),
    nowMs: Date.now(),
    activeAccountKeys: activeCodexKey ? { codex: activeCodexKey } : {},
    availableProviderIds: Object.keys(trayProviderImages),
    liveTokenRates: options.liveTokenRates || displayLiveTokenRateSamples(),
    liveTokenRateFormatter: options.liveTokenRateFormatter || ((value) => formatLiveTokenRate(value)),
    pluginViews: pluginTrayViews(layout)
  });
  const items = resolved.items.filter(item => !item.omit && (item.type !== 'plugin' || item.available)).map((item) => (
    item.type === 'text'
      && item.metric === 'account'
      && state.settings?.maskLimitAccountEmails === true
      ? { ...item, text: accountIdentityApi.maskEmailAddress(item.text) }
      : item
  ));
  if (options.skipCustomFrame?.(items, options.showProviderBadge === true)) return undefined;
  const segments = items.map((item) => renderCustomTrayItemCanvas(item, height, colors, options));
  if (!segments.length) return null;
  const gap = Math.max(1, Math.round(height * 0.03));
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, segments.reduce((width, segment) => width + segment.width, 0) + gap * Math.max(0, segments.length - 1));
  canvas.height = Math.max(16, Math.round(height));
  const ctx = canvas.getContext('2d');
  let x = 0;
  for (const segment of segments) {
    ctx.drawImage(segment, x, 0);
    x += segment.width + gap;
  }
  return canvas.toDataURL('image/png');
}

function barsDataUrlForMode(mode, size = 44, colors, options = {}) {
  const stats = options.stats || desktopSurfaceStats();
  if (mode === 'barsAllSessions') return renderAllSessionsIcon(stats, size, configuredLimitProviderOrder(), colors, options);
  const pickers = { barsSession: pickWorstSessionProvider, barsWeekly: pickWorstWeeklyProvider };
  return renderBarsIcon(stats, size, pickers[mode] || pickWorstProvider, colors, options);
}

function liveTokenRateTrayLayout() {
  return {
    version: trayLayoutApi.VERSION,
    items: [
      trayLayoutApi.createTrayLayoutItem('appIcon', { idFactory: () => 'live-rate-app-icon' }),
      trayLayoutApi.createTrayLayoutItem('liveTokenRate', { idFactory: () => 'live-rate-value' })
    ]
  };
}

function trayDataUrlForMode(mode, size = 44, colors, options = {}) {
  if (mode === 'liveTokenRate') {
    return renderCustomTrayLayout(
      options.stats || desktopSurfaceStats() || statsForTrayComposer(),
      liveTokenRateTrayLayout(),
      size,
      colors,
      options
    );
  }
  if (mode === 'custom') {
    return renderCustomTrayLayout(
      options.stats || desktopSurfaceStats() || statsForTrayComposer(),
      options.layout || state.settings?.trayCustomLayout,
      size,
      colors,
      {
        showProviderBadge: state.settings?.showTrayProviderBadge === true,
        ...options
      }
    );
  }
  if (mode === 'limitsAllSessions') {
    return renderLimitSessionsIcon(options.stats || desktopSurfaceStats(), size, configuredLimitProviderOrder(), colors, options);
  }
  return barsDataUrlForMode(mode, size, colors, options);
}

function customTrayFrame(mode, items, colors, showProviderBadge) {
  // Plugin canvas pixels can change without a change to the resolved layout.
  if (items.some(item => item.type === 'plugin')) return null;
  const images = [];
  const parts = items.map((item) => {
    const provider = customTrayItemProvider(item);
    if (provider) images.push(trayProviderImages[provider]);
    if (item.type === 'icon') return ['icon', provider];
    if (item.type === 'spacer') return ['spacer', item.variant, item.size];
    if (item.type === 'bars') return ['bars', provider, item.rows.slice(0, 2).map(row => row.percent)];
    if (item.type === 'stack') {
      return ['stack', provider, item.fontStyle, item.alignment,
        item.rows.slice(0, 2).map(row => [row.text, row.available])];
    }
    return ['text', item.fontStyle, item.text, item.available];
  });
  return { key: JSON.stringify([mode, colors, showProviderBadge, parts]), images };
}

const TRAY_LIVE_RATE_REPAINT_MS = 1000;
let trayLiveRateRepaintTimer = null;
let lastTrayLiveRatePaintAt = -Infinity;
let lastCustomTrayFrame = null;

async function maybeUpdateBarsIcon(options = {}) {
  if (options.refreshComposers !== false && isSettingsSurfaceVisible()) {
    refreshTrayComposers(options);
    if (edgeDockAvailable() && state.settings?.edgeDockEnabled === true) edgeDockComposer?.render();
    if (state.appInfo?.platform === 'darwin' && state.settings?.notchEnabled === true) notchItemsComposer?.render();
  } else {
    syncTrayProviderIconDemand();
    syncCustomTrayClockTimer();
  }
  const mode = state.settings?.trayContent;
  const generated = window.TokenMonitorTrayText.isGeneratedTrayIconMode(mode) && window.tokenMonitor.setTrayIcons;
  const mac = state.appInfo?.platform === 'darwin';
  if (generated && mac && options.coalesceLiveRate && (mode === 'liveTokenRate'
    || (mode === 'custom' && trayLayoutApi.liveTokenRateItems(state.settings.trayCustomLayout).length))) {
    const now = performance.now();
    const wait = TRAY_LIVE_RATE_REPAINT_MS - (now - lastTrayLiveRatePaintAt);
    if (wait > 0) {
      trayLiveRateRepaintTimer ??= setTimeout(() => {
        trayLiveRateRepaintTimer = null;
        void maybeUpdateBarsIcon({ refreshComposers: false, coalesceLiveRate: true });
      }, wait);
      return;
    }
    lastTrayLiveRatePaintAt = now;
  }
  if (trayLiveRateRepaintTimer !== null) {
    clearTimeout(trayLiveRateRepaintTimer);
    trayLiveRateRepaintTimer = null;
  }
  if (!generated) return;
  // Ink follows the surface the shell will draw this on, not the app's own theme
  // (see trayGeneratedIconColors) — on a dark taskbar the historical black made
  // the icon invisible.
  const colors = window.TokenMonitorTrayText.trayGeneratedIconColors(state.appInfo?.platform, state.systemDarkUi);
  let frame = null;
  const skipCustomFrame = mac ? (items, showProviderBadge) => {
    frame = customTrayFrame(mode, items, colors, showProviderBadge);
    return Boolean(frame && frame.key === lastCustomTrayFrame?.key
      && frame.images.every((image, index) => image === lastCustomTrayFrame.images[index]));
  } : undefined;
  const dataUrl = trayDataUrlForMode(mode, 44, colors, { trayInk: true, skipCustomFrame });
  if (dataUrl === undefined) return;
  lastCustomTrayFrame = frame;
  try {
    await window.tokenMonitor.setTrayIcons({ [mode]: dataUrl || null });
  } catch (_) {
    if (lastCustomTrayFrame === frame) lastCustomTrayFrame = null;
  }
}

function trayComposerProviderIcon(provider) {
  const id = provider === 'auto' ? 'app' : provider;
  const cached = trayProviderImages[id];
  if (cached) {
    try {
      return providerImageToPngDataUrl(cached, 44, false, {
        templateColor: floatingBubbleGeneratedColors().text
      });
    } catch (_) {}
  }
  if (id === 'app') return '../../../assets/icons/tray-token-monitor.png';
  const module = pluginLimitMetadata(id);
  const icon = module?.presentation?.icon;
  if (icon?.data) return icon.data;
  if (icon?.native) return window.TokenMonitorTrayProviderIcons.trayProviderIconSources([icon.native])[icon.native] || '';
  return module?.identityIcon || window.TokenMonitorTrayProviderIcons.trayProviderIconSources([id])[id] || '';
}

function trayComposerProviderChoices(currentProviders = [], options = {}) {
  const current = new Set(
    (Array.isArray(currentProviders) ? currentProviders : [currentProviders])
      .map((provider) => String(provider || '').trim().toLowerCase())
      .filter((provider) => provider && provider !== 'auto')
  );
  const available = new Set([...trayLayoutApi.providerOptions(desktopSurfaceStats() || {}).map(entry => entry.value), ...(state.pluginCatalog?.limits?.modules || []).map(module => module.id)]);
  const includeAll = options.includeAll === true;
  const catalogue = includeAll ? [...TRAY_ICON_PROVIDERS, ...(state.pluginCatalog?.limits?.modules || [])] : desktopLimitProviders();
  for (const id of current) if (!catalogue.some(provider => provider.id === id) && id.startsWith('plugin:')) {
    catalogue.push({ id, label: pluginLimitMetadata(id)?.label || id });
  }
  return [
    {
      value: 'auto',
      label: t('trayComposer.provider.auto'),
      detail: t('trayComposer.provider.autoDetail'),
      icon: trayComposerProviderIcon('auto')
    },
    ...catalogue
      .filter((provider) => includeAll || available.has(provider.id) || current.has(provider.id))
      .map((provider) => ({
        value: provider.id,
        label: provider.label,
        detail: includeAll || available.has(provider.id) ? '' : t('trayComposer.provider.unavailable'),
        icon: trayComposerProviderIcon(provider.id)
      }))
  ];
}

function trayComposerAccountChoices(provider) {
  const stats = desktopSurfaceStats() || {};
  const raw = provider === 'auto'
    ? desktopLimitProviders().flatMap((entry) => trayLayoutApi.accountOptions(stats, entry.id, t))
    : trayLayoutApi.accountOptions(stats, provider, t);
  return raw.map((entry) => ({
    value: entry.value,
    label: entry.label,
    detail: desktopLimitProviders().find((providerEntry) => providerEntry.id === entry.provider?.provider)?.label || entry.provider?.provider || '',
    icon: trayComposerProviderIcon(entry.provider?.provider)
  }));
}

function trayComposerSourcePreview(source) {
  const item = trayLayoutApi.createTrayLayoutItem('singleBar');
  item.rows = [{ ...item.rows[0], ...source }];
  return renderCustomTrayLayout(
    statsForTrayComposer(),
    { version: trayLayoutApi.VERSION, items: [item] },
    32,
    floatingBubbleGeneratedColors(),
    { templateIconColor: floatingBubbleGeneratedColors().text }
  );
}

function trayComposerWindowChoices(source) {
  const choices = trayLayoutApi.sourceWindowOptions(
    desktopSurfaceStats() || {},
    source
  ).map((entry) => {
    const selectedWindow = entry.selection?.window || entry.window;
    return {
      value: entry.value,
      label: trayComposerWindowLabel(entry),
      preview: trayComposerSourcePreview({ ...source, window: entry.value }),
      credits: selectedWindow?.metric === 'credits'
    };
  });
  if (choices.length) return choices;
  return [{
    value: 'primary',
    label: t('trayComposer.window.primary'),
    preview: trayComposerSourcePreview({ ...source, window: 'primary' })
  }];
}

function trayComposerWindowLabel(entry) {
  const kind = String(entry.kind || 'other').toLowerCase();
  const kindKey = `trayComposer.window.${kind}`;
  const translatedKind = t(kindKey);
  const kindLabel = translatedKind === kindKey ? t('trayComposer.window.primary') : translatedKind;
  const rawLabel = String(entry.label || '').trim();
  const normalizedLabel = rawLabel.toLowerCase();
  const redundantLabels = new Set([kind, 'session', 'daily', 'weekly', 'billing', 'total']);
  if (!rawLabel || redundantLabels.has(normalizedLabel)) return kindLabel;
  return `${kindLabel} · ${rawLabel}`;
}

function previewItemForStyle(style) {
  return trayLayoutApi.createTrayLayoutItem(style);
}

function renderTrayComposerItem(item, options = {}) {
  return renderCustomTrayLayout(
    statsForTrayComposer(),
    { version: trayLayoutApi.VERSION, items: [item] },
    36,
    floatingBubbleGeneratedColors(),
    { templateIconColor: floatingBubbleGeneratedColors().text, ...options }
  );
}

function renderTrayComposerFontPreview(item, fontStyle, options = {}) {
  return renderTrayComposerItem({ ...item, fontStyle }, options);
}

function trayPreviewUsageIconId(stats, mode) {
  if (mode === 'icon') return 'app';
  const period = ['tokensAll', 'costAll', 'bothAll'].includes(mode) ? 'allTime'
    : ['tokensMonth', 'costMonth', 'bothMonth'].includes(mode) ? 'month' : 'today';
  const metric = ['cost', 'costMonth', 'costAll'].includes(mode) ? 'cost' : 'tokens';
  return window.TokenMonitorTrayText.pickUsageProviderId(
    stats,
    metric,
    period,
    Object.keys(trayProviderImages)
  ) || 'app';
}

function joinTrayPreviewCanvases(segments, height = 44, gap = Math.max(1, Math.round(height * 0.03))) {
  const visible = segments.filter(Boolean);
  if (!visible.length) return '';
  const canvas = document.createElement('canvas');
  canvas.width = visible.reduce((width, segment) => width + segment.width, 0) + gap * Math.max(0, visible.length - 1);
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  let x = 0;
  for (const segment of visible) {
    ctx.drawImage(segment, x, 0);
    x += segment.width + gap;
  }
  return canvas.toDataURL('image/png');
}

function renderStandardUsageTrayPreview(mode, stats) {
  const height = 44;
  const colors = floatingBubbleGeneratedColors();
  const showProviderBadge = state.settings?.showTrayProviderBadge === true;
  const icon = renderCustomTrayItemCanvas(
    { type: 'icon', provider: trayPreviewUsageIconId(stats, mode) },
    height,
    colors,
    {
      showProviderBadge,
      templateIconColor: showProviderBadge ? '' : colors.text
    }
  );
  // Windows and Linux only get the icon; their text lives in the tooltip, so
  // previewing a title there would advertise something the tray never draws.
  if (mode === 'icon' || !window.TokenMonitorTrayText.trayShowsTitle(state.appInfo?.platform)) {
    return joinTrayPreviewCanvases([icon], height);
  }

  const text = window.TokenMonitorTrayText.formatTrayText(
    stats,
    mode,
    currentCurrency(),
    compactTokenDisplayOptions()
  );
  const title = text
    ? renderCustomTrayItemCanvas({ type: 'text', text, fontStyle: 'normal' }, height, colors)
    : null;
  return joinTrayPreviewCanvases([icon, title], height);
}

function renderStandardTrayPreview(mode, stats) {
  if (window.TokenMonitorTrayText.isGeneratedTrayIconMode(mode)) {
    const colors = floatingBubbleGeneratedColors();
    return {
      // Match the same high-resolution source that main resizes to the tray's 20 px height.
      generatedSrc: trayDataUrlForMode(mode, 44, colors, {
        stats,
        templateIconColor: colors.text
      })
    };
  }
  return { src: renderStandardUsageTrayPreview(mode, stats) };
}

function trayComposerPreview(surface) {
  if (surface === 'notch') {
    return { src: renderCustomTrayLayout(statsForTrayComposer(), state.settings?.notchCustomLayout, currentFloatingBubbleBitmapHeight(), floatingBubbleGeneratedColors(), { showProviderBadge: false }) };
  }
  const isTray = surface === 'tray';
  const contentKey = isTray ? 'trayContent' : 'floatingBubbleContent';
  const layoutKey = isTray ? 'trayCustomLayout' : 'floatingBubbleCustomLayout';
  const mode = state.settings?.[contentKey] || (isTray ? 'tokens' : 'icon');
  const stats = statsForTrayComposer();
  if (isTray) return renderStandardTrayPreview(mode, stats);
  if (window.TokenMonitorTrayText.isGeneratedTrayIconMode(mode)) {
    // Mirror renderFloatingBubbleContent exactly: the bubble draws provider
    // icons in colour, so no templateIconColor here — that is a menu-bar-only
    // requirement and would preview the bubble as monochrome.
    return {
      src: trayDataUrlForMode(mode, currentFloatingBubbleBitmapHeight(), floatingBubbleGeneratedColors(), {
        stats,
        layout: state.settings?.[layoutKey],
        contentOnly: mode === 'barsAllSessions' || mode === 'limitsAllSessions',
        providerContrastHalo: true,
        showProviderBadge: false
      })
    };
  }
  if (mode === 'icon') return { text: 'Σ' };
  return {
    text: window.TokenMonitorTrayText.formatTrayText(
      stats,
      mode,
      currentCurrency(),
      compactTokenDisplayOptions()
    ) || '—'
  };
}

function activateTrayComposer(surface) {
  const isTray = surface === 'tray';
  const contentKey = isTray ? 'trayContent' : 'floatingBubbleContent';
  const input = isTray ? els.trayContentInput : els.floatingBubbleContentInput;
  state.settings[contentKey] = 'custom';
  if (input) input.value = 'custom';
  if (isTray) void maybeUpdateBarsIcon();
  else renderFloatingBubbleContent();
  refreshTrayComposers();
  void saveSettings({ [contentKey]: 'custom' });
}

function createTrayComposer(surface) {
  const isTray = surface === 'tray';
  const isNotch = surface === 'notch';
  const root = isNotch ? els.notchComposer : isTray ? els.trayComposer : els.floatingBubbleComposer;
  const layoutKey = isNotch ? 'notchCustomLayout' : isTray ? 'trayCustomLayout' : 'floatingBubbleCustomLayout';
  const contentKey = isTray ? 'trayContent' : 'floatingBubbleContent';
  return window.TokenMonitorTrayComposer.createTrayComposer({
    root,
    surface,
    layoutApi: trayLayoutApi,
    getLayout: () => state.settings?.[layoutKey],
    getStylePreview: (style) => renderTrayComposerItem(
      previewItemForStyle(style),
      {
        showProviderBadge: isTray && state.settings?.showTrayProviderBadge === true,
        spacerGuide: style === 'spacer'
      }
    ),
    getFontStylePreview: (item, fontStyle) => renderTrayComposerFontPreview(item, fontStyle, {
      showProviderBadge: isTray && state.settings?.showTrayProviderBadge === true
    }),
    renderItem: (item) => renderTrayComposerItem(item, {
      showProviderBadge: isTray && state.settings?.showTrayProviderBadge === true
    }),
    getPreview: () => trayComposerPreview(surface),
    isEditable: () => isNotch || state.settings?.[contentKey] === 'custom',
    onCustomize: () => activateTrayComposer(surface),
    pluginChoices: () => (state.pluginCatalog?.plugins || []).filter(plugin => plugin.status === 'active')
      .flatMap(plugin => (plugin.views || []).filter(view => view.surfaces.includes('tray')).map(view => ({ ref: view.ref, title: `${plugin.name} · ${view.title || view.ref}` }))),
    providerChoices: trayComposerProviderChoices,
    accountChoices: trayComposerAccountChoices,
    windowChoices: trayComposerWindowChoices,
    label: t,
    onLayoutChange: (nextLayout, { commit }) => {
      state.settings[layoutKey] = trayLayoutApi.normalizeTrayLayout(nextLayout);
      observeDisplayLiveTokenRates(desktopSurfaceStats());
      if (isTray) void maybeUpdateBarsIcon({ refreshComposers: commit });
      else if (isNotch) { if (commit) refreshTrayComposers(); }
      else {
        renderFloatingBubbleContent();
        if (commit) refreshTrayComposers();
      }
      if (commit) void saveSettings({ [layoutKey]: state.settings[layoutKey] });
    }
  });
}

function syncCustomTrayClockTimer() {
  const clockNeeded = (
    state.settings?.trayContent === 'custom'
      && trayLayoutApi.trayLayoutNeedsClock(state.settings?.trayCustomLayout)
  ) || (
    state.settings?.floatingBubbleContent === 'custom'
      && trayLayoutApi.trayLayoutNeedsClock(state.settings?.floatingBubbleCustomLayout)
  );
  if (clockNeeded && !customTrayClockTimer) {
    customTrayClockTimer = setInterval(() => {
      void maybeUpdateBarsIcon({ refreshComposers: false });
      if (isRendererWindowHidden()) statsRenderScheduler.request();
      else renderFloatingBubbleContent();
    }, 30 * 1000);
  } else if (!clockNeeded && customTrayClockTimer) {
    clearInterval(customTrayClockTimer);
    customTrayClockTimer = null;
  }
}

function refreshTrayComposers(options) {
  if (isSettingsSurfaceVisible()) syncTrayProviderIconDemand();
  const surfaces = [
    { id: 'tray', root: els.trayComposer, visible: true },
    { id: 'floatingBubble', root: els.floatingBubbleComposer, visible: true },
    { id: 'notch', root: els.notchComposer, visibilityRoot: els.notchComposerDetails, visible: state.appInfo?.platform === 'darwin' && state.settings?.notchSummaryMode === 'custom' }
  ];
  window.TokenMonitorTrayComposer.syncTrayComposerSurfaces(
    surfaces,
    trayComposers,
    createTrayComposer
  );
  Object.values(trayComposers).forEach((composer) => composer?.refresh(options));
  syncCustomTrayClockTimer();
}

function loadImage(src) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error(`load failed: ${src}`));
    img.src = src;
  });
}

function providerImageToPngDataUrl(img, size, showBadge = false, options = {}) {
  const { trayProviderBadgeLayout } = window.TokenMonitorTrayProviderIcons;
  const layout = trayProviderBadgeLayout(size);
  const canvas = document.createElement('canvas');
  canvas.width = layout.iconSize;
  canvas.height = layout.iconSize;
  const ctx = canvas.getContext('2d');
  const imageInset = showBadge ? Math.max(1, Math.round(layout.iconSize * 0.07)) : 0;
  const imageSize = layout.iconSize - imageInset * 2;
  // Only the tray delivery marks itself standalone: there the mark is the whole
  // icon and Windows expects it to fill its cell. The composer's provider picker
  // renders previews through here too and keeps the composed optical inset.
  const optical = { standalone: options.standalone === true, platform: state.appInfo?.platform };
  if (showBadge) {
    ctx.save();
    ctx.shadowColor = 'rgba(255, 255, 255, 0.95)';
    ctx.shadowBlur = Math.max(2, Math.round(layout.iconSize * 0.1));
    paintProviderImage(ctx, img, imageInset, imageInset, imageSize, '', optical);
    ctx.restore();
  }
  drawProviderImage(
    ctx,
    img,
    imageInset,
    imageInset,
    imageSize,
    false,
    trayGlyphInk({ templateIconColor: options.templateColor, trayInk: options.trayInk }, img),
    optical
  );

  if (!showBadge) return canvas.toDataURL('image/png');

  const { x, y, badgeSize, radius, borderWidth } = layout;
  roundedRectPath(ctx, x, y, badgeSize, badgeSize, radius);
  ctx.fillStyle = '#1688f8';
  ctx.fill();
  ctx.lineWidth = borderWidth;
  ctx.strokeStyle = '#ffffff';
  ctx.stroke();

  // Draw the project's sigma mark as geometry so it remains crisp without a font dependency.
  const left = x + badgeSize * 0.29;
  const right = x + badgeSize * 0.72;
  const top = y + badgeSize * 0.27;
  const middle = y + badgeSize * 0.5;
  const bottom = y + badgeSize * 0.73;
  ctx.beginPath();
  ctx.moveTo(right, top);
  ctx.lineTo(left, top);
  ctx.lineTo(x + badgeSize * 0.56, middle);
  ctx.lineTo(left, bottom);
  ctx.lineTo(right, bottom);
  ctx.lineWidth = Math.max(2, badgeSize * 0.13);
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  ctx.strokeStyle = '#ffffff';
  ctx.stroke();
  return canvas.toDataURL('image/png');
}

function trayProviderIconDemand() {
  const demand = window.TokenMonitorTrayProviderIcons.trayProviderIconDemand({
    stats: state.stats,
    layouts: ['trayCustomLayout', 'floatingBubbleCustomLayout', 'notchCustomLayout']
      .map((key) => state.settings?.[key])
  });
  if (isSettingsSurfaceVisible()) {
    for (const { provider } of statsForTrayComposer().limits.providers) demand.add(provider);
  }
  return [...demand].filter((id) => trayIconProviderIds.has(id));
}

// A provider that starts reporting usage after startup needs its mark delivered
// before the tray can pick it. An id counts as requested while the latest
// finished delivery sent its mark to main or failed to load it, so a failed
// mark cannot turn every stats push into another delivery, while one dropped
// by a superseded delivery, or left out of a later one, is asked for again.
// Ids the current delivery is still loading are left to it.
function syncTrayProviderIconDemand() {
  if (!state.settings || !window.tokenMonitor.setTrayIcons) return;
  if (trayProviderIconDemand().some((id) => !trayProviderIconsRequested.has(id) && !trayProviderIconsLoading.has(id))) {
    void deliverTrayProviderIcons();
  }
}

// Draws only ever read the 128 px optical sample, so keep that canvas as the
// provider's image and let the decoded SVG go.
async function loadTrayProviderMark(path) {
  const sample = providerImageOpticalSample(await loadImage(path));
  trayProviderImageOpticalSamples.set(sample.canvas, sample);
  return sample.canvas;
}

async function deliverTrayProviderIcons(showBadge = state.settings?.showTrayProviderBadge === true) {
  if (!window.tokenMonitor.setTrayIcons) return;
  const deliveryId = trayProviderIconDeliveryGuard.begin();
  const demand = trayProviderIconDemand();
  trayProviderIconsLoading = new Set(demand);
  const sources = window.TokenMonitorTrayProviderIcons.trayProviderIconSources(demand);
  sources.app = '../../../assets/icons/tray-token-monitor.png';
  const modules = state.pluginCatalog?.limits?.modules || [];
  for (const module of modules) {
    const icon = module.presentation?.icon;
    const source = icon?.data || (icon?.native ? window.TokenMonitorTrayProviderIcons.trayProviderIconSources([icon.native])[icon.native] : module.identityIcon);
    if (source) sources[module.id] = source;
  }
  for (const id of Object.keys(trayProviderImages)) if (id.startsWith('plugin:') && !sources[id]) delete trayProviderImages[id];
  const icons = {};
  const failed = [];
  for (const [id, path] of Object.entries(sources)) {
    try {
      // Built-in marks never change, so a redelivery for the badge or the system
      // theme repaints from the kept sample. Plugin icons can, so reload those.
      const img = id.startsWith('plugin:')
        ? await loadImage(path)
        : trayProviderImages[id] || await loadTrayProviderMark(path);
      if (!trayProviderIconDeliveryGuard.isCurrent(deliveryId)) return;
      trayProviderImages[id] = img;
      trayProviderImageIds.set(img, id);
      if (!id.startsWith('plugin:')) icons[id] = providerImageToPngDataUrl(img, 44, showBadge, { trayInk: true, standalone: true });
    } catch (_) {
      if (!trayProviderIconDeliveryGuard.isCurrent(deliveryId)) return;
      failed.push(id);
      if (id.startsWith('plugin:')) delete trayProviderImages[id];
    }
  }
  if (!trayProviderIconDeliveryGuard.isCurrent(deliveryId)) return;
  // Drop absent built-in bitmaps so main can use its fallback until a fresh
  // mark arrives, even if it changes providers while the renderer is hidden.
  const cleared = Object.fromEntries([...trayIconProviderIds].map((id) => [id, null]));
  await window.tokenMonitor.setTrayIcons({ ...cleared, ...icons }, !showBadge);
  if (!trayProviderIconDeliveryGuard.isCurrent(deliveryId)) return;
  trayProviderIconsRequested.clear();
  for (const id of [...Object.keys(icons), ...failed]) trayProviderIconsRequested.add(id);
  trayProviderIconsLoading = new Set();
  // Provider images may unlock a richer bars icon now that they're cached.
  maybeUpdateBarsIcon({ refreshOpenPreview: true });
  renderFloatingBubbleContent();
}

function setAccountGroupExpanded(prefix, expanded, stateKey) {
  const toggle = document.getElementById(`${prefix}SettingsToggle`);
  const details = document.getElementById(`${prefix}SettingsDetails`);
  const group = document.getElementById(`${prefix}AccountGroup`) || document.getElementById(`${prefix}CookieGroup`);
  if (!toggle || !details) return;
  const next = Boolean(expanded);
  if (stateKey) state[stateKey] = next;
  accountShellApi.setExpanded({
    toggle, details, group, expanded: next,
    onChange: (open) => syncLimitProviderAccountExpansion(prefix, open)
  });
}

function syncLimitProviderAccountExpansion(providerId, expanded) {
  if (!LIMIT_PROVIDER_ACCOUNT_NODES[providerId] && !limitAccountForm(providerId)) return;
  if (expanded) {
    setLimitProviderSettingsExpanded(providerId);
  } else if (state.limitProviderSettingsExpanded === providerId) {
    setLimitProviderSettingsExpanded('');
  }
}

function setThirdPartyAdapterFields(...args) { return legacyAccountOwners.thirdparty.setThirdPartyAdapterFields(...args); }

function setCursorStatusText(el, text) {
  if (el.textContent !== text) el.textContent = text;
  if (el.getAttribute('aria-label') !== text) el.setAttribute('aria-label', text);
}

function renderCodexAccounts(...args) { return legacyAccountOwners.codex.renderCodexAccounts(...args); }

// Account cards reflect THIS machine's configured credential, so read the
// local device's RAW limits from state.stats.devices — NOT the collapsed
// state.stats.limits.providers. In sync mode, aggregateLimits() collapses a
// local `unauthorized` row out in favor of a remote `ok` (providerCollapseKey
// for grok and keyless minimax rows is just the provider name;
// pickBetterProvider keeps the higher statusRank). Searching the aggregate
// would miss the local row and fall back to the remote `ok`, falsely reporting
// an invalid local key as Linked. Only legacy/non-aggregated stats without a
// `devices` array may fall back to the aggregate; once raw device rows are
// present they are authoritative.
function localDeviceLimitsProviders() {
  return accountIdentityApi.localDeviceLimitsProviders(
    state.stats,
    state.settings?.deviceId || ''
  );
}

// Settings can paint a just-completed local probe before the usage/Hub
// snapshot catches up. Keep the per-device presentation once it has caught up.
function settingsLocalDeviceLimitsProviders() {
  const deviceId = state.settings?.deviceId || '';
  if (settingsLocalLimits?.deviceId !== deviceId) return localDeviceLimitsProviders();
  const local = settingsLocalLimits.limits;
  const published = state.stats?.devices?.find(device => device.deviceId === deviceId)?.limits;
  if (published?.updatedAt && published.updatedAt >= local.updatedAt) {
    if (published.updatedAt > local.updatedAt) return localDeviceLimitsProviders();
    // Millisecond timestamps can tie across different quota results. Only
    // hand back to the published presentation when it contains the result.
    const publishedRows = (published.providers || []).map(({ stale: _stale, ...row }) => row);
    if (JSON.stringify(publishedRows) === JSON.stringify(local.providers)) return localDeviceLimitsProviders();
  }
  return accountIdentityApi.localDeviceLimitsProviders({ devices: [settingsLocalLimits] }, deviceId);
}

function localProviderStatus(name) {
  const localProviders = localDeviceLimitsProviders();
  if (localProviders !== null) {
    return localProviders.find((provider) => provider.provider === name) || null;
  }
  return (state.stats?.limits?.providers || []).find((provider) => provider.provider === name) || null;
}

// Automatic account rows must not promote a Hub aggregate to a local login.
function strictLocalProviderStatuses(name) {
  const localDeviceId = state.settings?.deviceId || '';
  if (!localDeviceId && Array.isArray(state.stats?.devices)) return [];
  const local = settingsLocalDeviceLimitsProviders();
  const providers = local !== null ? local
    : state.mode !== 'sync' && (!state.settings?.hubMode || state.settings.hubMode === 'local')
      ? state.stats?.limits?.providers || [] : [];
  return providers.filter(provider => provider.provider === name
    && (!provider.sourceDeviceId || provider.sourceDeviceId === localDeviceId));
}

function localProviderStatuses(name) {
  const localProviders = settingsLocalDeviceLimitsProviders();
  const providers = localProviders !== null
    ? localProviders
    : (state.stats?.limits?.providers || []);
  return providers.filter((provider) => provider.provider === name);
}

function renderWorkbuddyStatus(...args) { return legacyAccountOwners.workbuddy.renderWorkbuddyStatus(...args); }

function renderAntigravityStatus(...args) { return legacyAccountOwners.antigravity.renderAntigravityStatus(...args); }

function renderMimoStatus(...args) { return legacyAccountOwners.mimo.renderMimoStatus(...args); }

function clearDisabledLimitProviderPendingChecks(enabledProviders) {
  for (const providerName of (state.settings?.limitAccountForms || []).map((form) => form.id)) {
    if (!enabledProviders.has(providerName)) clearExternalProviderCheckPending(providerName);
  }
}

function externalProviderForAccount(providerName) {
  // Muse's manual credential panel owns only the web session, not its CLI login.
  const provider = providerName === 'muse'
    ? localProviderStatuses('muse').find((row) => row.source === 'web') || null
    : localProviderStatus(providerName);
  const config = limitAccountForm(providerName)?.status;
  const pendingSince = Number(config ? state[config.pendingKey] : 0);
  if (!provider || !pendingSince) return provider;
  const updatedAt = Date.parse(provider.updatedAt || '');
  if (!Number.isFinite(updatedAt) || updatedAt < pendingSince) return null;
  state[config.pendingKey] = 0;
  cancelExternalProviderCheckSettle(providerName);
  externalProviderCheckSettled.delete(providerName);
  return provider;
}

function externalProviderAccountLinked(providerName) {
  const config = limitAccountForm(providerName)?.status;
  const provider = externalProviderForAccount(providerName);
  return Boolean(config && state.settings?.[config.configuredKey]) && provider?.status === 'ok';
}

function setAccountPanelMessage(providerName, message) {
  if (message) state.accountPanelMessages[providerName] = message;
  else delete state.accountPanelMessages[providerName];
}

const externalProviderCheckSettleTimers = new Map();
const externalProviderCheckSettled = new Set();
const EXTERNAL_PROVIDER_CHECK_SETTLE_MS = 15_000;

function cancelExternalProviderCheckSettle(providerName) {
  const timer = externalProviderCheckSettleTimers.get(providerName);
  if (timer === undefined) return;
  clearTimeout(timer);
  externalProviderCheckSettleTimers.delete(providerName);
}

function scheduleExternalProviderCheckSettle(providerName) {
  cancelExternalProviderCheckSettle(providerName);
  const timer = setTimeout(() => {
    externalProviderCheckSettleTimers.delete(providerName);
    const config = limitAccountForm(providerName)?.status;
    if (!config || Number(state[config.pendingKey] || 0) <= 0) return;
    // Stop the spinner, but keep the save-time cutoff: a record dated before
    // this save must never be able to confirm the new credential.
    externalProviderCheckSettled.add(providerName);
    renderExternalProviderStatus(providerName);
  }, EXTERNAL_PROVIDER_CHECK_SETTLE_MS);
  externalProviderCheckSettleTimers.set(providerName, timer);
}

function markExternalProviderCheckPending(providerName, checkedSince = Date.now()) {
  const config = limitAccountForm(providerName)?.status;
  if (!config) return;
  state[config.pendingKey] = checkedSince;
  externalProviderCheckSettled.delete(providerName);
  clearExternalProviderPendingStatus(providerName);
  scheduleExternalProviderCheckSettle(providerName);
}

function clearExternalProviderCheckPending(providerName) {
  cancelExternalProviderCheckSettle(providerName);
  externalProviderCheckSettled.delete(providerName);
  const config = limitAccountForm(providerName)?.status;
  if (config) state[config.pendingKey] = 0;
}

function clearExternalProviderPendingStatus(providerName) {
  if (providerName === 'muse') {
    // Only this device's Web Cookie changed. Keep its CLI and remote readings.
    const localDeviceId = state.settings?.deviceId || '';
    const keepSource = (provider) => provider.provider !== 'muse' || provider.source !== 'web';
    const localDevice = state.stats?.devices?.find((device) => device.deviceId === localDeviceId);
    if (Array.isArray(localDevice?.limits?.providers)) {
      localDevice.limits.providers = localDevice.limits.providers.filter(keepSource);
    }
    if (Array.isArray(state.stats?.limits?.providers)) {
      state.stats.limits.providers = state.stats.limits.providers.filter((provider) => keepSource(provider)
        || (provider.sourceDeviceId
          ? provider.sourceDeviceId !== localDeviceId
          : Array.isArray(state.stats?.devices)));
    }
    return;
  }
  if (!Array.isArray(state.stats?.limits?.providers)) return;
  state.stats.limits.providers = state.stats.limits.providers.filter((provider) => provider.provider !== providerName);
}

function apiKeyAccountStatusText(providerName, provider, configured, source, enabled = true) {
  if (providerName === 'alibaba' && provider?.source === 'cli') source = 'cli';
  const accountStatus = limitProviderPresentationApi.apiKeyAccountStatus(provider, configured, enabled);
  if (accountStatus === 'linked') {
    // A ZCode-discovered login is an OAuth-style link, not a pasted API key,
    // so it reads as connected the way Zed's linked sessions do.
    const linkedKey = providerName === 'zai' && source === 'zcode-auto'
      ? 'settings.zai.statusLinked'
      : providerName === 'factory' && source === 'droid-env'
        ? 'settings.factory.statusDroidEnv'
        : providerName === 'cline' && source === 'cline-signin'
          ? 'settings.cline.statusSignin'
          : null;
    return t(linkedKey || (source === 'env' ? `settings.${providerName}.statusEnv` : `settings.${providerName}.statusSet`));
  }
  if (accountStatus === 'invalid') {
    // Cline's two lanes refuse in different places, and this row names the lane the
    // credential came from rather than always the key field: Cline owns recovery for
    // the discovered sign-in, while Token Monitor owns the configured API key. Every
    // other provider here keeps the one statusInvalid string.
    const invalidKey = providerName === 'cline' && source === 'cline-signin'
      ? 'settings.cline.statusSigninInvalid'
      : `settings.${providerName}.statusInvalid`;
    return t(invalidKey);
  }
  if (accountStatus === 'notConfigured') return t(`settings.${providerName}.statusNotSet`);
  const statusKeys = {
    checking: 'settings.common.checking',
    disabled: 'settings.limits.status.disabled',
    limited: 'settings.common.limited',
    unavailable: 'settings.common.unavailable',
    notChecked: 'settings.common.notChecked',
    error: 'settings.common.error'
  };
  return t(statusKeys[accountStatus] || 'settings.common.error');
}

function setExternalAccountExpanded(providerName, expanded) {
  const details = document.getElementById(`${providerName}SettingsDetails`);
  const toggle = document.getElementById(`${providerName}SettingsToggle`);
  if (!details || !toggle) return;
  const next = Boolean(expanded);
  state[`${providerName}AccountExpanded`] = next;
  accountShellApi.setExpanded({
    toggle, details, group: limitProviderAccountGroup(providerName), expanded: next,
    onChange: (open) => syncLimitProviderAccountExpansion(providerName, open)
  });
}

function claudeAccountStatusText(...args) { return legacyAccountOwners.claude.claudeAccountStatusText(...args); }

function renderClaudeWebAccounts(...args) { return legacyAccountOwners.claude.renderClaudeWebAccounts(...args); }

function renderExternalProviderStatus(providerName) {
  const config = limitAccountForm(providerName)?.status;
  const statusEl = document.getElementById(`${providerName}AccountStatus`);
  const openBtn = document.getElementById(`${providerName}OpenBrowser`);
  const logoutBtn = document.getElementById(`${providerName}LogoutButton`);
  const manualPanel = document.getElementById(`${providerName}ManualPanel`);
  const errorEl = document.getElementById(`${providerName}ErrorMessage`);
  const retained = providerName === 'volcengine' && state.settings?.volcengineFixedCredentialsStored === true;
  if (providerName === 'volcengine') {
    const fixedForm = document.getElementById('volcengineFixedCredentialForm');
    fixedForm?.classList.toggle('hidden', !retained);
    if (fixedForm && !retained) fixedForm.open = false;
    if (fixedForm && retained) {
      for (const key of ['volcengineRegion', 'volcengineAgentRegion']) {
        const input = document.getElementById(`${key}Input`);
        const region = state.settings[key] || '';
        // Follow stored settings until the user edits the value, including
        // intentionally clearing it to fall back to the provider's region.
        const unchanged = input.value === (input.defaultValue || '');
        input.defaultValue = region;
        if (unchanged) input.value = region;
      }
    }
  }
  if (!retained && statusEl && limitAccountForm(providerName)?.accountSlots && !limitAccountForm(providerName)?.accountSlotOwner) {
    const summary = accountSlotPanels.get(providerName)?.summary();
    if (summary?.total) {
      setCursorStatusText(statusEl, t('settings.slots.connectedCount', summary));
      return;
    }
    const cliSetup = providerName === 'volcengine' && limitProviderEnabled(providerName)
      && strictLocalProviderStatuses(providerName).find(row => row.source === 'cli' && row.status === 'notConfigured' && !row.stale);
    setCursorStatusText(statusEl, cliSetup
      ? translatedLimitProviderTag(limitProviderPresentationApi.limitProviderStatusLabel(cliSetup))
      : t(limitAccountForm(providerName).emptyKey));
    return;
  }
  if (!config || !statusEl || !openBtn || !logoutBtn || !manualPanel || !errorEl) return;

  const source = state.settings?.[config.sourceKey] || '';
  const wasPending = Number(state[config.pendingKey] || 0) > 0;
  const provider = externalProviderForAccount(providerName);
  // The message line is state, not DOM: this runs on every stats push, and a
  // line written straight into the element would be wiped by the next one.
  // A "saved but not yet confirmed" notice retires once a record newer than
  // the save arrives, because the pill then carries the real answer.
  if (state.accountPanelMessages[providerName]?.untilChecked && provider) {
    delete state.accountPanelMessages[providerName];
  }
  const message = state.accountPanelMessages[providerName];
  errorEl.textContent = message ? t(message.key, message.params) : '';
  errorEl.classList.toggle('hidden', !message);
  errorEl.classList.toggle('error', message?.tone !== 'notice');
  const cliAccount = providerName === 'alibaba' && provider?.source === 'cli';
  const configured = Boolean(state.settings?.[config.configuredKey] || cliAccount);
  const enabled = limitProviderEnabled(providerName);
  const settled = externalProviderCheckSettled.has(providerName);
  const pending = enabled && Number(state[config.pendingKey] || 0) > 0 && !settled;
  const linked = externalProviderAccountLinked(providerName);
  // A pending check that comes back linked folds the panel: the refresh that
  // followed the save may have returned before the new record did.
  if (wasPending && !pending && linked) setExternalAccountExpanded(providerName, false);
  const form = limitAccountForm(providerName);
  if (form) limitAccountPanelsApi.syncCredentialFields(form, { document, settings: state.settings });
  if (providerName === 'claude') renderClaudeWebAccounts();
  // Once the settle window lapses without a fresh record, show "not checked"
  // instead of a permanent spinner; the cutoff above still blocks the old
  // record from being read as a confirmed link.
  const statusProvider = provider || (settled && configured && enabled ? { status: 'noSyncedData' } : null);
  let statusText = pending ? t('settings.common.checking')
    : apiKeyAccountStatusText(providerName, statusProvider, configured, source, enabled);
  if (cliAccount && !pending) statusText = `CLI · ${statusText}`;
  setCursorStatusText(statusEl, providerName === 'claude' && !pending
    ? claudeAccountStatusText(statusText) : statusText);
  // A local ZCode install keeps the Z.ai row honest when unchecked: the
  // auto-discovered plans still exist, so the pill shows auto-detect instead
  // of the final "disabled" state the generic seven-state map lands on.
  if (providerName === 'zai' && !enabled && state.settings?.zcodeLoginDetected === true) {
    setCursorStatusText(statusEl, t('settings.limits.connection.autoDetect'));
  }
  manualPanel.classList.toggle('hidden', linked && !limitAccountForm(providerName)?.accountSlots);
  openBtn.classList.toggle('hidden', linked);
  if (providerName === 'claude') {
    const showForm = legacyAccountOwners.claude.editor.open ?? (!(state.settings?.claudeManagedAccounts || []).length && !state.settings?.claudeWebLegacyCookieConfigured);
    manualPanel.classList.toggle('hidden', !showForm);
    document.getElementById('claudeWebOrganizationRow')?.classList.toggle('hidden', !showForm || ![...(document.getElementById('claudeWebOrganizationIdInput')?.options || [])].some(option => option.value));
    openBtn.classList.remove('hidden');
  }
  const discoveredLogin = (providerName === 'zai' && source === 'zcode-auto')
    || (providerName === 'cline' && source === 'cline-signin')
    || cliAccount
    || providerName === 'hark';
  if (discoveredLogin) {
    // The discovered login is not user-entered, so the override input and the
    // console link stay reachable instead of hiding behind linked. Cline's stored
    // sign-in is the same situation as Zai's ZCode login.
    manualPanel.classList.remove('hidden');
    openBtn.classList.remove('hidden');
  }
  const canClearConfiguredCredential = retained || (source === 'settings' && configured);
  logoutBtn.classList.toggle('hidden', !canClearConfiguredCredential);
  if (providerName === 'claude') logoutBtn.classList.add('hidden');
  renderSettingsSummaries();
}

function renderOpenCodeProfiles(...args) { return legacyAccountOwners.opencode.renderOpenCodeProfiles(...args); }

// A merge that would land two credentials of the same kind on one account is
// refused rather than resolved: confirming that two accounts are the same is a
// different question from choosing which of two cookies to keep.

// A merge confirmation names one specific proposal: this credential, into this
// account. Editing the field withdraws it, so the click the main process
// receives is consent to what the user is looking at.
//
// Hiding the button is not enough on its own, because the answer that offers it
// arrives after an await: an edit made while that request is in flight is
// overtaken by the reply, and the button comes back describing the proposal the
// user has just moved on from. So a withdrawal advances a revision the reply is
// checked against, and a reply from a superseded revision is dropped rather
// than shown. The same rule reached four call sites by copy, which is why it
// lives in one place now.
//
// There is deliberately one way to take an offer down. A plain hide looks
// harmless on the cancel paths (Escape, a blur onto nothing) but leaves the
// revision where it was, so the reply to the request the user just cancelled
// still matched and put the button back — the original bug, reached through the
// other door. Everything that ends an offer withdraws it.

// Element ids for a row, from the account name.
//
// Reversible rather than sanitized. Replacing everything outside a safe set with
// `_` is not injective, so two accounts a user is perfectly entitled to name —
// `a b` and `a_b`, or `a/b` and `a_b` — landed on one id, and whichever rendered
// first collected the other's status. `encodeURIComponent` is injective and
// leaves no whitespace, which is the only thing an id may not contain.
//
// A counter would work too, but these two call sites are independent: one
// renders the row, the other looks it up from a later status reply. A pure
// function of the name cannot drift between them the way a shared table can.

// One credential inside an expanded account. Renaming moves it to another
// account name, which is what splits a binding apart or forms a new one;
// deleting drops just this credential and leaves the rest of the account.

// `ambient` counts toward both halves: it is a row in the list and it is what
// the limits card reads on a machine with nothing configured, so leaving it out
// reports "0/0" beside live quota.

function renderMinimaxApiKeys(...args) { return legacyAccountOwners.minimax.renderMinimaxApiKeys(...args); }

function renderThirdPartyProfiles(...args) { return legacyAccountOwners.thirdparty.renderThirdPartyProfiles(...args); }

function renderCursorStatus(...args) { return legacyAccountOwners.cursor.renderCursorStatus(...args); }

// Every quota push reaches every account owner through one interface, so no
// owner's rows or header can keep the status they had before a refresh
// answered. Claude is the exception: its rows are derived from the readings,
// so renderExternalProviderStatus('claude') rebuilds them with its header.
function refreshAccountOwnerReadings() {
  for (const owner of Object.values(legacyAccountOwners)) owner.refreshReadings?.();
}

function setupCursorAccountUI() {
 for (const owner of Object.values(legacyAccountOwners)) owner.setup?.();
}

function initSettingsAnimationWrappers() {
  const selectors = [
    '.settings-section-details',
    '.cursor-settings-details',
    '.advanced-settings-details',
    '.app-update-notes-details',
    '.hub-mode-fields',
    '.presence-feature-body',
    '#opencodeManualPanel',
    '#cursorManualPanel',
    '.credential-manual-panel'
  ].join(', ');

  document.querySelectorAll(selectors).forEach(el => {
    if (el.children.length === 1 && el.firstChild.classList?.contains('accordion-animation-inner')) return;

    const inner = document.createElement('div');
    // Keep specific class for specific paddings, but add common class for animation
    const innerSpecificClass = el.classList.contains('cursor-settings-details')
      ? 'cursor-settings-details-inner'
      : el.classList.contains('settings-section-details')
        ? 'settings-section-details-inner'
        : '';

    inner.className = ['accordion-animation-inner', innerSpecificClass].filter(Boolean).join(' ');
    while (el.firstChild) {
      inner.appendChild(el.firstChild);
    }
    el.appendChild(inner);
    el.classList.add('accordion-animated-container');
  });
}

initSettingsAnimationWrappers();
syncContentForm = window.TokenMonitorSyncContentForm.createSyncContentForm({
  document, bridge: window.tokenMonitor, t, saveSettings, getSettings: () => state.settings
});
setupSettingsAccordion(
  document.getElementById('syncContentGroup'), document.getElementById('syncContentToggle'),
  document.getElementById('syncContentDetails'), expanded => syncContentForm.setExpanded(expanded)
);
setupSettingsSections();
displaySettings = window.TokenMonitorDisplaySettings.create({
  document, root: document.getElementById('windowSettingsDetails').querySelector('.settings-section-details-inner'),
  t, platform: () => state.appInfo?.platform, settings: () => state.settings,
  helpPopover: window.TokenMonitorHelpPopover,
  cancelScroll: noteSettingsInteraction,
  stopWindowShortcutRecording
});
let legacyAccountOwners;
function createLegacyAccountOwners() {
 const owners = {};
 owners.codex = window.TokenMonitorCodexAccountOwner.create({ document, window, providerLabel: LIMIT_PROVIDERS.find(entry => entry.id === 'codex').label, initial: {codexSignInBusy: state.codexSignInBusy, codexLoginStatus: state.codexLoginStatus, codexWorkspaceChoices: state.codexWorkspaceChoices, codexWorkspaceId: state.codexWorkspaceId, codexLoginUrl: state.codexLoginUrl, codexLoginOutput: state.codexLoginOutput, codexAccountError: state.codexAccountError, codexSignInFlowId: state.codexSignInFlowId, codexAccountExpanded: state.codexAccountExpanded}, getSettings: () => state.settings, getAccountContext: () => limitAccountContext('codex'), accountControl: codexAccountControl, getActiveAccount: () => state.codexActiveAccount, setDetailTooltip: (...args) => limitWindowsView.setDetailTooltip(...args), preserveScroll: preserveSettingsPanelScroll, localProviderStatuses, applySettings: settings => applyPersistedSettings(settings, state.settingsPushRevision), setAccountGroupExpanded: (...args) => setAccountGroupExpanded(...args), accountShellApi, t: (...args) => t(...args), isSettingsSurfaceVisible: (...args) => isSettingsSurfaceVisible(...args), renderSettingsSummaries: (...args) => renderSettingsSummaries(...args), limitProviderPresentationApi, accountIdentityApi, refreshStats: (...args) => refreshStats(...args), copyToClipboard: (...args) => copyToClipboard(...args) });
 Object.defineProperty(state, 'codexSignInBusy', { configurable: true, get: () => owners.codex.state.codexSignInBusy, set: value => { owners.codex.state.codexSignInBusy = value; } });
 Object.defineProperty(state, 'codexLoginStatus', { configurable: true, get: () => owners.codex.state.codexLoginStatus, set: value => { owners.codex.state.codexLoginStatus = value; } });
 Object.defineProperty(state, 'codexWorkspaceChoices', { configurable: true, get: () => owners.codex.state.codexWorkspaceChoices, set: value => { owners.codex.state.codexWorkspaceChoices = value; } });
 Object.defineProperty(state, 'codexWorkspaceId', { configurable: true, get: () => owners.codex.state.codexWorkspaceId, set: value => { owners.codex.state.codexWorkspaceId = value; } });
 Object.defineProperty(state, 'codexLoginUrl', { configurable: true, get: () => owners.codex.state.codexLoginUrl, set: value => { owners.codex.state.codexLoginUrl = value; } });
 Object.defineProperty(state, 'codexLoginOutput', { configurable: true, get: () => owners.codex.state.codexLoginOutput, set: value => { owners.codex.state.codexLoginOutput = value; } });
 Object.defineProperty(state, 'codexAccountError', { configurable: true, get: () => owners.codex.state.codexAccountError, set: value => { owners.codex.state.codexAccountError = value; } });
 Object.defineProperty(state, 'codexSignInFlowId', { configurable: true, get: () => owners.codex.state.codexSignInFlowId, set: value => { owners.codex.state.codexSignInFlowId = value; } });
 Object.defineProperty(state, 'codexAccountExpanded', { configurable: true, get: () => owners.codex.state.codexAccountExpanded, set: value => { owners.codex.state.codexAccountExpanded = value; } });
 owners.cursor = window.TokenMonitorCursorAccountOwner.create({ document, window, providerLabel: LIMIT_PROVIDERS.find(entry => entry.id === 'cursor').label, initial: {cursorAccount: state.cursorAccount, cursorAccountExpanded: state.cursorAccountExpanded}, getSettings: () => state.settings, getAccountContext: () => limitAccountContext('cursor'), preserveScroll: preserveSettingsPanelScroll, localProviderStatuses, applySettings: settings => applyPersistedSettings(settings, state.settingsPushRevision), setAccountGroupExpanded: (...args) => setAccountGroupExpanded(...args), isSettingsSurfaceVisible: (...args) => isSettingsSurfaceVisible(...args), accountShellApi, t: (...args) => t(...args), accountShellErrors, setCursorStatusText: (...args) => setCursorStatusText(...args), setSettingsSectionExpanded: (...args) => setSettingsSectionExpanded(...args), renderSettingsSummaries: (...args) => renderSettingsSummaries(...args), limitProviderPresentationApi, refreshStats: (...args) => refreshStats(...args), setAccountShellError: (...args) => setAccountShellError(...args), accountProfileSaves });
 Object.defineProperty(state, 'cursorAccount', { configurable: true, get: () => owners.cursor.state.cursorAccount, set: value => { owners.cursor.state.cursorAccount = value; } });
 Object.defineProperty(state, 'cursorAccountExpanded', { configurable: true, get: () => owners.cursor.state.cursorAccountExpanded, set: value => { owners.cursor.state.cursorAccountExpanded = value; } });
 owners.antigravity = window.TokenMonitorAntigravityAccountOwner.create({ document, window, providerLabel: LIMIT_PROVIDERS.find(entry => entry.id === 'antigravity').label, initial: {antigravityAccountError: state.antigravityAccountError, antigravitySignInBusy: state.antigravitySignInBusy, antigravityAccountExpanded: state.antigravityAccountExpanded}, getSettings: () => state.settings, getAccountContext: () => limitAccountContext('antigravity'), preserveScroll: preserveSettingsPanelScroll, localProviderStatuses, strictLocalProviderStatuses, applySettings: settings => applyPersistedSettings(settings, state.settingsPushRevision), setAccountGroupExpanded: (...args) => setAccountGroupExpanded(...args), isSettingsSurfaceVisible: (...args) => isSettingsSurfaceVisible(...args), accountShellApi, t: (...args) => t(...args), renderSettingsSummaries: (...args) => renderSettingsSummaries(...args), limitProviderPresentationApi, translatedLimitProviderTag: (...args) => translatedLimitProviderTag(...args), refreshStats: (...args) => refreshStats(...args) });
 Object.defineProperty(state, 'antigravityAccountError', { configurable: true, get: () => owners.antigravity.state.antigravityAccountError, set: value => { owners.antigravity.state.antigravityAccountError = value; } });
 Object.defineProperty(state, 'antigravitySignInBusy', { configurable: true, get: () => owners.antigravity.state.antigravitySignInBusy, set: value => { owners.antigravity.state.antigravitySignInBusy = value; } });
 Object.defineProperty(state, 'antigravityAccountExpanded', { configurable: true, get: () => owners.antigravity.state.antigravityAccountExpanded, set: value => { owners.antigravity.state.antigravityAccountExpanded = value; } });
 owners.mimo = window.TokenMonitorMimoAccountOwner.create({ document, window, providerLabel: LIMIT_PROVIDERS.find(entry => entry.id === 'mimo').label, initial: {mimoAccountError: state.mimoAccountError, mimoAccountExpanded: state.mimoAccountExpanded}, getSettings: () => state.settings, getAccountContext: () => limitAccountContext('mimo'), preserveScroll: preserveSettingsPanelScroll, localProviderStatuses, applySettings: settings => applyPersistedSettings(settings, state.settingsPushRevision), setAccountGroupExpanded: (...args) => setAccountGroupExpanded(...args), t: (...args) => t(...args), isSettingsSurfaceVisible: (...args) => isSettingsSurfaceVisible(...args), accountShellApi, renderSettingsSummaries: (...args) => renderSettingsSummaries(...args), translatedLimitProviderTag: (...args) => translatedLimitProviderTag(...args), limitProviderPresentationApi, refreshStats: (...args) => refreshStats(...args) });
 Object.defineProperty(state, 'mimoAccountError', { configurable: true, get: () => owners.mimo.state.mimoAccountError, set: value => { owners.mimo.state.mimoAccountError = value; } });
 Object.defineProperty(state, 'mimoAccountExpanded', { configurable: true, get: () => owners.mimo.state.mimoAccountExpanded, set: value => { owners.mimo.state.mimoAccountExpanded = value; } });
 owners.workbuddy = window.TokenMonitorWorkbuddyAccountOwner.create({ document, window, providerLabel: LIMIT_PROVIDERS.find(entry => entry.id === 'workbuddy').label, initial: {workbuddyAccountsRevision: state.workbuddyAccountsRevision, workbuddyMutationBusy: state.workbuddyMutationBusy, workbuddySignInBusy: state.workbuddySignInBusy, workbuddyCancelBusy: state.workbuddyCancelBusy, workbuddyAccountError: state.workbuddyAccountError, workbuddyLoginAttempt: state.workbuddyLoginAttempt, workbuddyPendingLoginResult: state.workbuddyPendingLoginResult, workbuddyLoginStatusKey: state.workbuddyLoginStatusKey, workbuddyAccountExpanded: state.workbuddyAccountExpanded}, getSettings: () => state.settings, getAccountContext: () => limitAccountContext('workbuddy'), preserveScroll: preserveSettingsPanelScroll, localProviderStatuses, applySettings: settings => applyPersistedSettings(settings, state.settingsPushRevision), t: (...args) => t(...args), renderSettingsSummaries: (...args) => renderSettingsSummaries(...args), refreshStats: (...args) => refreshStats(...args), accountShellApi, accountIdentityApi, translatedLimitProviderTag: (...args) => translatedLimitProviderTag(...args), limitProviderPresentationApi, setAccountGroupExpanded: (...args) => setAccountGroupExpanded(...args) });
 Object.defineProperty(state, 'workbuddyAccountsRevision', { configurable: true, get: () => owners.workbuddy.state.workbuddyAccountsRevision, set: value => { owners.workbuddy.state.workbuddyAccountsRevision = value; } });
 Object.defineProperty(state, 'workbuddyMutationBusy', { configurable: true, get: () => owners.workbuddy.state.workbuddyMutationBusy, set: value => { owners.workbuddy.state.workbuddyMutationBusy = value; } });
 Object.defineProperty(state, 'workbuddySignInBusy', { configurable: true, get: () => owners.workbuddy.state.workbuddySignInBusy, set: value => { owners.workbuddy.state.workbuddySignInBusy = value; } });
 Object.defineProperty(state, 'workbuddyCancelBusy', { configurable: true, get: () => owners.workbuddy.state.workbuddyCancelBusy, set: value => { owners.workbuddy.state.workbuddyCancelBusy = value; } });
 Object.defineProperty(state, 'workbuddyAccountError', { configurable: true, get: () => owners.workbuddy.state.workbuddyAccountError, set: value => { owners.workbuddy.state.workbuddyAccountError = value; } });
 Object.defineProperty(state, 'workbuddyLoginAttempt', { configurable: true, get: () => owners.workbuddy.state.workbuddyLoginAttempt, set: value => { owners.workbuddy.state.workbuddyLoginAttempt = value; } });
 Object.defineProperty(state, 'workbuddyPendingLoginResult', { configurable: true, get: () => owners.workbuddy.state.workbuddyPendingLoginResult, set: value => { owners.workbuddy.state.workbuddyPendingLoginResult = value; } });
 Object.defineProperty(state, 'workbuddyLoginStatusKey', { configurable: true, get: () => owners.workbuddy.state.workbuddyLoginStatusKey, set: value => { owners.workbuddy.state.workbuddyLoginStatusKey = value; } });
 Object.defineProperty(state, 'workbuddyAccountExpanded', { configurable: true, get: () => owners.workbuddy.state.workbuddyAccountExpanded, set: value => { owners.workbuddy.state.workbuddyAccountExpanded = value; } });
 owners.claude = window.TokenMonitorClaudeAccountOwner.create({ document, window, strictLocalProviderStatuses, providerLabel: LIMIT_PROVIDERS.find(entry => entry.id === 'claude').label, accountShellApi, initial: {}, getSettings: () => state.settings, getAccountContext: () => limitAccountContext('claude'), preserveScroll: preserveSettingsPanelScroll, localProviderStatuses, applySettings: settings => applyPersistedSettings(settings, state.settingsPushRevision), t: (...args) => t(...args), setAccountPanelMessage: (...args) => setAccountPanelMessage(...args), renderExternalProviderStatus: (...args) => renderExternalProviderStatus(...args), commitAccountCredential: (...args) => commitAccountCredential(...args), refreshStats: (...args) => refreshStats(...args), apiKeyAccountStatusText: (...args) => apiKeyAccountStatusText(...args), limitProviderEnabled: (...args) => limitProviderEnabled(...args), currentLocale: (...args) => currentLocale(...args) });

 owners.opencode = window.TokenMonitorOpencodeAccountOwner.create({ document, window, providerLabel: LIMIT_PROVIDERS.find(entry => entry.id === 'opencode').label, initial: {opencodeProfileCount: state.opencodeProfileCount}, getSettings: () => state.settings, getAccountContext: () => limitAccountContext('opencode'), preserveScroll: preserveSettingsPanelScroll, localProviderStatuses, applySettings: settings => applyPersistedSettings(settings, state.settingsPushRevision), setAccountGroupExpanded: (...args) => setAccountGroupExpanded(...args), isSettingsSurfaceVisible: (...args) => isSettingsSurfaceVisible(...args), renderAccountShellError: (...args) => renderAccountShellError(...args), accountProfileRequests, accountProfileStatuses, t: (...args) => t(...args), renderSettingsSummaries: (...args) => renderSettingsSummaries(...args), setAccountShellError: (...args) => setAccountShellError(...args), accountShellApi, encodeURIComponent: (...args) => encodeURIComponent(...args), accountProfileSaves });
 Object.defineProperty(state, 'opencodeProfileCount', { configurable: true, get: () => owners.opencode.state.opencodeProfileCount, set: value => { owners.opencode.state.opencodeProfileCount = value; } });
 owners.minimax = window.TokenMonitorMinimaxAccountOwner.create({ document, window, providerLabel: LIMIT_PROVIDERS.find(entry => entry.id === 'minimax').label, initial: {minimaxAccountExpanded: state.minimaxAccountExpanded}, getSettings: () => state.settings, getAccountContext: () => limitAccountContext('minimax'), preserveScroll: preserveSettingsPanelScroll, localProviderStatuses, applySettings: settings => applyPersistedSettings(settings, state.settingsPushRevision), limitProviderEnabled: (...args) => limitProviderEnabled(...args), limitProviderPresentationApi, accountShellApi, t: (...args) => t(...args), translatedLimitProviderTag: (...args) => translatedLimitProviderTag(...args), apiKeyAccountStatusText: (...args) => apiKeyAccountStatusText(...args), isSettingsSurfaceVisible: (...args) => isSettingsSurfaceVisible(...args), accountProfileRequests, accountProfileSaves, setAccountShellError: (...args) => setAccountShellError(...args), refreshStats: (...args) => refreshStats(...args), renderSettingsSummaries: (...args) => renderSettingsSummaries(...args), setExternalAccountExpanded: (...args) => setExternalAccountExpanded(...args) });
 Object.defineProperty(state, 'minimaxAccountExpanded', { configurable: true, get: () => owners.minimax.state.minimaxAccountExpanded, set: value => { owners.minimax.state.minimaxAccountExpanded = value; } });
 owners.thirdparty = window.TokenMonitorThirdpartyAccountOwner.create({ document, window, providerLabel: LIMIT_PROVIDERS.find(entry => entry.id === 'thirdparty').label, initial: {thirdPartyAccountExpanded: state.thirdPartyAccountExpanded}, getSettings: () => state.settings, getAccountContext: () => limitAccountContext('thirdparty'), preserveScroll: preserveSettingsPanelScroll, localProviderStatuses, applySettings: settings => applyPersistedSettings(settings, state.settingsPushRevision), setAccountGroupExpanded: (...args) => setAccountGroupExpanded(...args), t: (...args) => t(...args), limitProviderPresentationApi, optionalFiniteNumber: (...args) => optionalFiniteNumber(...args), formatCompactMoney: (...args) => formatCompactMoney(...args), currentLocale: (...args) => currentLocale(...args), limitProviderEnabled: (...args) => limitProviderEnabled(...args), accountShellApi, renderSettingsSummaries: (...args) => renderSettingsSummaries(...args), setAccountShellError: (...args) => setAccountShellError(...args), isSettingsSurfaceVisible: (...args) => isSettingsSurfaceVisible(...args), renderAccountShellError: (...args) => renderAccountShellError(...args), accountProfileRequests, accountProfileSaves, refreshStats: (...args) => refreshStats(...args) });
 Object.defineProperty(state, 'thirdPartyAccountExpanded', { configurable: true, get: () => owners.thirdparty.state.thirdPartyAccountExpanded, set: value => { owners.thirdparty.state.thirdPartyAccountExpanded = value; } });
 return owners;
}
legacyAccountOwners = createLegacyAccountOwners();
// 账户状态从 Tauri 只读快照同步，不启动原版登录窗口或读取其他客户端凭据。
const selectProviderIcons = new Map();
const appSelects = window.TokenMonitorAppSelects.mount({
  document, t, fonts: fontSettingsApi,
  providerIcon(id) {
    if (!limitMarksWithIcon.has(id)) return null;
    if (!selectProviderIcons.has(id)) selectProviderIcons.set(id, doc => {
      const icon = doc.createElement('span');
      icon.className = `limit-icon row-icon-${id}`;
      return icon;
    });
    return selectProviderIcons.get(id);
  }
});
window.addEventListener('pagehide', () => appSelects.destroy(), { once: true });
init();
