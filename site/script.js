(() => {
  const root = document.documentElement;
  const menu = document.querySelector("#menu");
  const navigation = document.querySelector("#navigation");
  const language = document.querySelector("[data-language-select]");
  const theme = document.querySelector("[data-theme-select]");
  const systemTheme = matchMedia("(prefers-color-scheme: dark)");
  const tabs = [...document.querySelectorAll('[role="tab"]')];
  let request = 0;
  let copy = {};

  function save(key, value) {
    try { localStorage.setItem("tokenmeter-site-" + key, value); } catch { /* 仅本页生效。 */ }
  }

  function restore(key, select) {
    try { select.value = localStorage.getItem("tokenmeter-site-" + key) || "auto"; } catch { /* 默认跟随系统。 */ }
    if (!select.value) select.value = "auto";
  }

  function setPreview(image) {
    const key = image.dataset.i18nSrc;
    const dark = key === "panel_light_src" && root.dataset.theme === "dark";
    const src = dark ? copy.panel_dark_src || "./assets/panel-dark.webp" : copy[key] || image.dataset.original;
    image.src = image.closest("a").href = src;
  }

  const images = [...document.querySelectorAll("[data-i18n-src]")];
  images.forEach(image => { image.dataset.original = image.getAttribute("src"); });

  function applyTheme() {
    const dark = theme.value === "dark" || (theme.value === "auto" && systemTheme.matches);
    root.dataset.theme = dark ? "dark" : "light";
    document.querySelector('meta[name="theme-color"]').content = dark ? "#0d1423" : "#f7faff";
    setPreview(images[0]);
  }

  function preferredLanguage() {
    if (language.value !== "auto") return language.value;
    for (const name of navigator.languages || [navigator.language]) {
      const code = name.split(/[-_]/)[0].toLowerCase();
      if (code === "zh") return /hant|tw|hk|mo/i.test(name) ? "zh-TW" : "zh-CN";
      if (["en", "ja", "ko"].includes(code)) return code;
    }
    return "zh-CN";
  }

  async function applyLanguage() {
    const id = ++request;
    const locale = preferredLanguage();
    try {
      const response = await fetch("./locales/" + locale + ".json");
      if (!response.ok) throw Error("Missing translation");
      const translations = await response.json();
      // 用户快速切换时，迟到的旧翻译不能覆盖新选择。
      if (id !== request) return;
      copy = translations;
      root.lang = locale;
      for (const [attribute, property] of [["data-i18n", "textContent"], ["data-i18n-alt", "alt"], ["data-i18n-aria", "ariaLabel"]]) {
        document.querySelectorAll("[" + attribute + "]").forEach(element => {
          const value = copy[element.getAttribute(attribute)];
          if (value) element[property] = value;
        });
      }
      document.title = copy.meta_title;
      document.querySelectorAll('meta[property="og:title"],meta[name="twitter:title"]').forEach(el => { el.content = copy.meta_title; });
      document.querySelectorAll('meta[name="description"],meta[property="og:description"],meta[name="twitter:description"]').forEach(el => { el.content = copy.meta_description; });
      document.querySelector('meta[property="og:locale"]').content = locale.replace("-", "_");
      document.querySelector("#language-name").textContent = language.querySelector('[value="' + locale + '"]').text;
      images.forEach(setPreview);
    } catch {
      // 本地直接打开或请求失败时，显示的选项与实际语言保持一致。
      if (id === request) language.value = root.lang;
    }
  }

  restore("theme", theme);
  restore("language", language);
  applyTheme();
  applyLanguage();
  theme.addEventListener("change", () => { save("theme", theme.value); applyTheme(); });
  language.addEventListener("change", () => { save("language", language.value); applyLanguage(); });
  systemTheme.addEventListener("change", applyTheme);
  window.addEventListener("languagechange", () => { if (language.value === "auto") applyLanguage(); });

  function setMenu(open) {
    menu.setAttribute("aria-expanded", String(open));
    navigation.classList.toggle("open", open);
  }
  menu.addEventListener("click", () => setMenu(!navigation.classList.contains("open")));
  document.addEventListener("click", event => {
    if (!menu.contains(event.target)) setMenu(false);
  });
  document.addEventListener("keydown", event => {
    if (event.key === "Escape" && navigation.classList.contains("open")) {
      setMenu(false);
      menu.focus();
    }
  });
  matchMedia("(max-width: 900px)").addEventListener("change", () => setMenu(false));

  function selectTab(selected) {
    tabs.forEach(tab => {
      const active = tab === selected;
      tab.setAttribute("aria-selected", String(active));
      tab.tabIndex = active ? 0 : -1;
      document.getElementById(tab.getAttribute("aria-controls")).hidden = !active;
    });
  }
  tabs.forEach((tab, index) => {
    tab.addEventListener("click", () => selectTab(tab));
    tab.addEventListener("keydown", event => {
      const positions = { ArrowLeft: index - 1, ArrowRight: index + 1, Home: 0, End: tabs.length - 1 };
      if (!Object.hasOwn(positions, event.key)) return;
      event.preventDefault();
      const next = tabs[(positions[event.key] + tabs.length) % tabs.length];
      selectTab(next);
      next.focus();
    });
  });

  // 同一条曲线沿两侧展开，保持放大后的线条清晰。
  const waves = document.querySelector("#waves");
  for (let i = 0; i < 30; i++) {
    const line = document.createElementNS("http://www.w3.org/2000/svg", "path");
    line.setAttribute("d", `M 0 ${545 + i * 5} C 400 ${800 - i * 3} 550 ${305 + i * 14} 860 ${460 + i * 3} S 1280 ${55 + i * 18} 1500 ${135 + i * 10}`);
    waves.append(line);
  }
})();
