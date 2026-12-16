(() => {
  if (location.origin === 'https://auth.openai.com') return 'login'
  if (location.origin !== 'https://platform.openai.com') return null
  if (/^\/(?:login|auth)(?:\/|$)/.test(location.pathname)) return 'login'
  if (!/^\/settings\/organization\/billing(?:\/overview)?\/?$/.test(location.pathname)) return null
  // 仅接受紧跟余额标题的美元金额，避免误取充值金额、消费额或自动充值阈值。
  const match = document.body?.innerText.match(
    /^(?:Credit balance|Available balance|Remaining credits|可用余额|余额|可用餘額|餘額)[:：]?\s*(?:US)?\$\s*(-?(?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d+)?)\s*(?:USD)?[ \t]*$/im,
  )
  return match ? Number(match[1].replaceAll(',', '')) : null
})()
