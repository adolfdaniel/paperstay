try {
  const appearance = localStorage.getItem('paperstay-appearance')
  if (appearance === 'light' || appearance === 'dark') {
    document.documentElement.dataset.theme = appearance
  }
} catch {}
