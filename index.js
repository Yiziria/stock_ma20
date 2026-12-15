const { app, BrowserWindow, nativeTheme, Menu, ipcMain, globalShortcut } = require('electron');
const https = require('https');

const MARKET_QUOTE_URL = 'https://qt.gtimg.cn/q=';
const MARKET_INDEX_SYMBOLS = ['sh000001', 'sz399001', 'sz399006'];
const MARKET_BREADTH_SYMBOLS = ['bkqtRank_A_sh', 'bkqtRank_A_sz'];
const MARKET_REQUEST_TIMEOUT = 8000;
const SECTOR_REQUEST_TIMEOUT = 6000;
const EASTMONEY_QUOTE_API = 'https://push2.eastmoney.com/api/qt';
const EASTMONEY_SEARCH_API = 'https://searchapi.eastmoney.com/api/suggest/get';
const EASTMONEY_HEADERS = {
  Accept: 'application/json, text/plain, */*',
  Referer: 'https://quote.eastmoney.com/'
};
const TITLE_BAR_HEIGHT = 28;
const stockIndustryCache = new Map();
const industryBoardCache = new Map();

function requestText(url, options = {}) {
  const {
    encoding = 'latin1',
    headers = {},
    timeout = MARKET_REQUEST_TIMEOUT,
    redirectCount = 0
  } = options;

  return new Promise((resolve, reject) => {
    const request = https.get(url, {
      headers: {
        Accept: '*/*',
        'Accept-Language': 'zh-CN,zh;q=0.9',
        'Cache-Control': 'no-cache',
        Referer: 'https://gu.qq.com/',
        'User-Agent': 'Mozilla/5.0',
        ...headers
      }
    }, (response) => {
      if (response.statusCode >= 300 && response.statusCode < 400 && response.headers.location) {
        response.resume();
        if (redirectCount >= 3) {
          reject(new Error('行情接口重定向次数过多'));
          return;
        }
        requestText(new URL(response.headers.location, url).toString(), {
          ...options,
          redirectCount: redirectCount + 1
        }).then(resolve, reject);
        return;
      }

      if (response.statusCode < 200 || response.statusCode >= 300) {
        response.resume();
        reject(new Error(`行情接口返回 HTTP ${response.statusCode}`));
        return;
      }

      let body = '';
      response.setEncoding(encoding);
      response.on('data', (chunk) => {
        body += chunk;
        if (body.length > 512 * 1024) {
          request.destroy(new Error('行情接口响应过大'));
        }
      });
      response.on('end', () => {
        resolve(body);
      });
      response.on('error', reject);
    });

    request.setTimeout(timeout, () => {
      request.destroy(new Error('行情接口请求超时'));
    });
    request.on('error', reject);
  });
}

function wait(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function requestJson(url, attempts = 2) {
  let lastError;

  for (let attempt = 1; attempt <= attempts; attempt += 1) {
    try {
      const body = await requestText(url, {
        encoding: 'utf8',
        headers: EASTMONEY_HEADERS,
        timeout: SECTOR_REQUEST_TIMEOUT
      });
      return JSON.parse(body);
    } catch (error) {
      lastError = error;
      if (attempt < attempts) {
        await wait(attempt * 300);
      }
    }
  }

  throw lastError;
}

function parseTencentQuotes(body) {
  const quotes = {};
  const quotePattern = /v_([a-zA-Z0-9_]+)="([^"]*)";/g;
  let match;
  while ((match = quotePattern.exec(body)) !== null) {
    quotes[match[1]] = match[2].split('~');
  }
  return quotes;
}

function parseQuoteTime(value) {
  const match = /^(\d{4})(\d{2})(\d{2})(\d{2})(\d{2})(\d{2})$/.exec(value || '');
  if (!match) {
    return null;
  }

  const [, year, month, day, hour, minute, second] = match;
  return Date.parse(`${year}-${month}-${day}T${hour}:${minute}:${second}+08:00`);
}

function sumQuoteField(quotes, fieldIndex) {
  return MARKET_BREADTH_SYMBOLS.reduce((total, symbol) => {
    const value = Number(quotes[symbol]?.[fieldIndex]);
    return total + (Number.isFinite(value) ? value : 0);
  }, 0);
}

async function getMarketOverview() {
  const symbols = [...MARKET_INDEX_SYMBOLS, ...MARKET_BREADTH_SYMBOLS];
  const body = await requestText(`${MARKET_QUOTE_URL}${symbols.join(',')}&_=${Date.now()}`);
  const quotes = parseTencentQuotes(body);

  const indices = MARKET_INDEX_SYMBOLS.map((symbol) => {
    const quote = quotes[symbol];
    if (!quote) {
      return null;
    }

    return {
      symbol: symbol.toUpperCase(),
      current: Number(quote[3]),
      change: Number(quote[31]),
      percent: Number(quote[32])
    };
  }).filter(Boolean);

  if (indices.length === 0) {
    throw new Error('行情接口未返回指数数据');
  }

  const breadthAvailable = MARKET_BREADTH_SYMBOLS.every((symbol) => quotes[symbol]);
  const breadth = breadthAvailable ? {
    up: sumQuoteField(quotes, 2),
    flat: sumQuoteField(quotes, 3),
    down: sumQuoteField(quotes, 4),
    timestamp: parseQuoteTime(quotes[MARKET_INDEX_SYMBOLS[0]]?.[30])
  } : null;

  return { indices, breadth };
}

ipcMain.handle('get-market-overview', getMarketOverview);

function normalizeWatchSymbol(value) {
  const normalized = String(value || '').trim().toUpperCase();
  const aShare = /^(SH|SZ)(\d{6})$/.exec(normalized);
  if (aShare) {
    return `${aShare[1]}${aShare[2]}`;
  }

  const hkShare = /^(?:HK\.?)?(\d{5})$/.exec(normalized);
  if (hkShare) {
    return `HK${hkShare[1]}`;
  }

  return null;
}

function toEastmoneyStockSecid(normalizedSymbol) {
  const aShare = /^(SH|SZ)(\d{6})$/.exec(normalizedSymbol);
  if (aShare) {
    return `${aShare[1] === 'SH' ? 1 : 0}.${aShare[2]}`;
  }

  const hkShare = /^HK(\d{5})$/.exec(normalizedSymbol);
  if (hkShare) {
    return `116.${hkShare[1]}`;
  }

  return null;
}

async function getStockIndustry(normalizedSymbol) {
  if (stockIndustryCache.has(normalizedSymbol)) {
    return stockIndustryCache.get(normalizedSymbol);
  }

  const secid = toEastmoneyStockSecid(normalizedSymbol);
  if (!secid) {
    return null;
  }

  try {
    const response = await requestJson(
      `${EASTMONEY_QUOTE_API}/stock/get?secid=${encodeURIComponent(secid)}&fields=f57,f58,f127`
    );
    const industry = response?.data?.f127;
    if (typeof industry === 'string' && industry.trim()) {
      const normalizedIndustry = industry.trim();
      stockIndustryCache.set(normalizedSymbol, normalizedIndustry);
      return normalizedIndustry;
    }
  } catch (error) {
    console.warn(`获取股票 ${normalizedSymbol} 的行业分类失败:`, error.message);
  }

  return null;
}

async function getIndustryBoardCode(industryName) {
  if (industryBoardCache.has(industryName)) {
    return industryBoardCache.get(industryName);
  }

  try {
    const response = await requestJson(
      `${EASTMONEY_SEARCH_API}?input=${encodeURIComponent(industryName)}&type=14&count=20`
    );
    const candidates = response?.QuotationCodeTable?.Data || [];
    const board = candidates.find((item) =>
      item?.Name === industryName &&
      item?.SecurityTypeName === '板块' &&
      String(item?.MktNum) === '90' &&
      /^BK\d+$/.test(item?.Code || '')
    );

    if (board) {
      industryBoardCache.set(industryName, board.Code);
      return board.Code;
    }

    industryBoardCache.set(industryName, null);
  } catch (error) {
    console.warn(`获取行业板块 ${industryName} 的代码失败:`, error.message);
  }

  return null;
}

async function getStockSectorQuotes(symbols) {
  const requestedSymbols = Array.isArray(symbols)
    ? [...new Set(symbols.map((symbol) => String(symbol || '').trim()).filter(Boolean))].slice(0, 100)
    : [];
  if (requestedSymbols.length === 0) {
    return [];
  }

  const normalizedByOriginal = new Map();
  const uniqueNormalized = new Set();
  requestedSymbols.forEach((symbol) => {
    const normalized = normalizeWatchSymbol(symbol);
    normalizedByOriginal.set(symbol, normalized);
    if (normalized) {
      uniqueNormalized.add(normalized);
    }
  });

  const industryEntries = [];
  for (const normalized of uniqueNormalized) {
    industryEntries.push([normalized, await getStockIndustry(normalized)]);
  }
  const industryByNormalized = new Map(industryEntries);
  const uniqueIndustries = [...new Set(industryEntries.map(([, industry]) => industry).filter(Boolean))];
  const boardEntries = [];
  for (const industry of uniqueIndustries) {
    boardEntries.push([industry, await getIndustryBoardCode(industry)]);
  }
  const boardByIndustry = new Map(boardEntries);
  const uniqueBoardCodes = [...new Set(boardEntries.map(([, code]) => code).filter(Boolean))];
  const quoteByBoardCode = new Map();

  for (let index = 0; index < uniqueBoardCodes.length; index += 50) {
    const batch = uniqueBoardCodes.slice(index, index + 50);
    const secids = batch.map((code) => `90.${code}`).join(',');
    try {
      const response = await requestJson(
        `${EASTMONEY_QUOTE_API}/ulist.np/get?fltt=2&secids=${encodeURIComponent(secids)}&fields=f12,f14,f3&_=${Date.now()}`
      );
      (response?.data?.diff || []).forEach((quote) => {
        if (quote?.f12) {
          quoteByBoardCode.set(quote.f12, quote);
        }
      });
    } catch (error) {
      console.warn('获取行业板块行情失败:', error.message);
    }
  }

  return requestedSymbols.map((original) => {
    const normalized = normalizedByOriginal.get(original);
    const industry = normalized ? industryByNormalized.get(normalized) : null;
    const boardCode = industry ? boardByIndustry.get(industry) : null;
    const quote = boardCode ? quoteByBoardCode.get(boardCode) : null;
    const hasPercent = quote?.f3 !== null && quote?.f3 !== undefined && quote?.f3 !== '';
    const percent = hasPercent ? Number(quote.f3) : NaN;

    return {
      symbol: original,
      key: normalized || original,
      industry: industry || null,
      name: quote?.f14 || industry || null,
      percent: Number.isFinite(percent) ? percent : null
    };
  });
}

ipcMain.handle('get-stock-sectors', (event, symbols) => getStockSectorQuotes(symbols));

const createWindow = () => {
    // 从 localStorage 获取透明度设置，默认 0.9
    let opacity = 0.9;
    try {
        const fs = require('fs');
        const path = require('path');
        const userDataPath = app.getPath('userData');
        const settingsPath = path.join(userDataPath, 'settings.json');
        if (fs.existsSync(settingsPath)) {
            const settings = JSON.parse(fs.readFileSync(settingsPath, 'utf8'));
            if (settings.opacity !== undefined) {
                opacity = settings.opacity;
            }
        }
    } catch (e) {
        console.log('读取透明度设置失败:', e);
    }
    
    const win = new BrowserWindow({
      // width: localStorage.getItem('width')??300,
      // height: localStorage.getItem('heihgt')??360
      width: 300,
      height: 360,
      opacity: opacity,
      titleBarStyle: 'hidden',
      titleBarOverlay: {
        color: '#fcfafa',
        symbolColor: '#555555',
        height: TITLE_BAR_HEIGHT
      },
      webPreferences: {
        nodeIntegration: true,
        // 官网似乎说是默认 false，但是这里必须设置 contextIsolation
        contextIsolation: false
    },
    // 保持窗口在最上层
    alwaysOnTop: true
    })

    ipcMain.on('set-titlebar-theme', (event, isDarkMode) => {
      if (win.isDestroyed()) {
        return;
      }
      win.setTitleBarOverlay({
        color: isDarkMode ? '#1a1a1a' : '#fcfafa',
        symbolColor: isDarkMode ? '#ffffff' : '#555555',
        height: TITLE_BAR_HEIGHT
      });
    });

    win.loadFile('index.html')
    //打开开发者工具
    // win.webContents.openDevTools()

   win.on('resized',(e) =>{

     let bounds = win.getContentBounds();
    win.webContents.send("save-content-bounds", {
      width:bounds.width,
      height:bounds.height
    });

  })

  ipcMain.on('content-bounds', (event, arg) => {
    console.log(arg) 
    win.setBounds(arg)
  })
  
  // 监听设置透明度的消息
  ipcMain.on('set-opacity', (event, opacity) => {
    console.log('设置透明度:', opacity);
    win.setOpacity(parseFloat(opacity));
    // 保存到文件
    try {
        const fs = require('fs');
        const path = require('path');
        const userDataPath = app.getPath('userData');
        const settingsPath = path.join(userDataPath, 'settings.json');
        const settings = { opacity: opacity };
        fs.writeFileSync(settingsPath, JSON.stringify(settings));
        console.log('透明度设置已保存');
    } catch (e) {
        console.log('保存透明度设置失败:', e);
    }
  });

  // 注册全局快捷键 Shift+X
  let isWindowVisible = true;
  globalShortcut.register('Shift+X', () => {
    isWindowVisible = !isWindowVisible;
    if (isWindowVisible) {
      win.show();
      win.setAlwaysOnTop(true);
    } else {
      win.hide();
    }
  });

   
  }


  //创建窗口
  app.whenReady().then(() => {
    createWindow()
    app.on('activate', function () {
        if (BrowserWindow.getAllWindows().length === 0) createWindow()
      })

      nativeTheme.themeSource = 'dark'

      Menu.setApplicationMenu(null)

    
      
  })


// 除了 macOS 外，当所有窗口都被关闭的时候退出程序。 因此，通常对程序和它们在
// 任务栏上的图标来说，应当保持活跃状态，直到用户使用 Cmd + Q 退出。
  app.on('window-all-closed', function () {
    if (process.platform !== 'darwin') app.quit()
  })
