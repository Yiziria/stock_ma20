const { app, BrowserWindow, nativeTheme, Menu, ipcMain, globalShortcut } = require('electron');
const https = require('https');

const MARKET_QUOTE_URL = 'https://qt.gtimg.cn/q=';
const MARKET_INDEX_SYMBOLS = ['sh000001', 'sz399001', 'sz399006'];
const MARKET_BREADTH_SYMBOLS = ['bkqtRank_A_sh', 'bkqtRank_A_sz'];
const MARKET_REQUEST_TIMEOUT = 8000;
const TITLE_BAR_HEIGHT = 28;

function requestText(url, redirectCount = 0) {
  return new Promise((resolve, reject) => {
    const request = https.get(url, {
      headers: {
        Accept: '*/*',
        'Accept-Language': 'zh-CN,zh;q=0.9',
        'Cache-Control': 'no-cache',
        Referer: 'https://gu.qq.com/',
        'User-Agent': 'Mozilla/5.0'
      }
    }, (response) => {
      if (response.statusCode >= 300 && response.statusCode < 400 && response.headers.location) {
        response.resume();
        if (redirectCount >= 3) {
          reject(new Error('行情接口重定向次数过多'));
          return;
        }
        requestText(new URL(response.headers.location, url).toString(), redirectCount + 1).then(resolve, reject);
        return;
      }

      if (response.statusCode < 200 || response.statusCode >= 300) {
        response.resume();
        reject(new Error(`行情接口返回 HTTP ${response.statusCode}`));
        return;
      }

      let body = '';
      // 接口使用 GBK 编码，这里只解析 ASCII 数字和分隔符，无需转码。
      response.setEncoding('latin1');
      response.on('data', (chunk) => {
        body += chunk;
        if (body.length > 512 * 1024) {
          request.destroy(new Error('行情接口响应过大'));
        }
      });
      response.on('end', () => {
        resolve(body);
      });
    });

    request.setTimeout(MARKET_REQUEST_TIMEOUT, () => {
      request.destroy(new Error('行情接口请求超时'));
    });
    request.on('error', reject);
  });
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
