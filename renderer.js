// 导入 electron 的 ipcRenderer 模块
const { ipcRenderer } = require('electron')

const REALTIME_REFRESH_INTERVAL = 3000;
const HIDDEN_MARKET_INDICES_KEY = 'hidden_market_indices';
const MARKET_INDEX_CONFIG = {
    SH000001: { name: '沪', code: 'SH000001', current: 'market-sh-current', percent: 'market-sh-percent' },
    SZ399001: { name: '深', code: 'SZ399001', current: 'market-sz-current', percent: 'market-sz-percent' },
    SZ399006: { name: '创', code: 'SZ399006', current: 'market-cy-current', percent: 'market-cy-percent' }
};
let marketOverviewRequestInFlight = false;
let stockSectorRequestInFlight = false;
let stockSectorQuotes = new Map();

// 从 localStorage 中获取'codes'和'names'的数据
let codes = getStorageData('codes')
let names = getStorageData('names')

console.log('启动时加载的数据:', {codes, names}); // 调试信息

// 初始化界面边界
initBounds();

applyMarketIndexVisibility();
refreshMarketOverview();

// 如果 codes 和 names 数组都非空，则获取股票数据
if(codes.length > 0 && names.length > 0){
    console.log('启动时获取股票数据:', codes.join(',')); // 调试信息
    getStockData(true, codes.join(','));
    refreshStockSectors();
} else {
    console.log('启动时未获取股票数据，原因：codes 长度=', codes.length, 'names 长度=', names.length); // 调试信息
}

function getStorageData(key) {
    let data = localStorage.getItem(key);
    if (data === null || data === '') {
        return [];
    } else {
        return data.split(',');
    }
}

function findMarketIndexConfig(value) {
    const normalized = String(value || '').toUpperCase();
    return Object.values(MARKET_INDEX_CONFIG).find(config =>
        value === config.name || normalized === config.code
    );
}

function getHiddenMarketIndices() {
    try {
        const stored = JSON.parse(localStorage.getItem(HIDDEN_MARKET_INDICES_KEY) || '[]');
        return new Set(
            Array.isArray(stored)
                ? stored.filter(code => MARKET_INDEX_CONFIG[code])
                : []
        );
    } catch (error) {
        console.warn('读取大盘指数显示状态失败:', error);
        return new Set();
    }
}

function saveHiddenMarketIndices(hiddenIndices) {
    localStorage.setItem(HIDDEN_MARKET_INDICES_KEY, JSON.stringify([...hiddenIndices]));
}

function applyMarketIndexVisibility() {
    const hiddenIndices = getHiddenMarketIndices();
    document.querySelectorAll('tr[data-market-index="true"]').forEach(row => {
        row.hidden = hiddenIndices.has(row.dataset.marketSymbol);
    });
}

function setMarketIndexVisible(config, visible) {
    const hiddenIndices = getHiddenMarketIndices();
    if (visible) {
        hiddenIndices.delete(config.code);
    } else {
        hiddenIndices.add(config.code);
    }
    saveHiddenMarketIndices(hiddenIndices);
    applyMarketIndexVisibility();
}

function formatMarketValue(value) {
    const number = Number(value);
    return Number.isFinite(number) ? number.toFixed(2) : '--';
}

function updateMarketIndex(index) {
    const config = MARKET_INDEX_CONFIG[index.symbol];
    if (!config) {
        return;
    }

    const currentElement = document.getElementById(config.current);
    const percentElement = document.getElementById(config.percent);
    const percent = Number(index.percent);

    if (!currentElement || !percentElement) {
        return;
    }

    currentElement.textContent = formatMarketValue(index.current);
    if (!Number.isFinite(percent)) {
        percentElement.textContent = '--';
        percentElement.classList.remove('stock-up', 'stock-down', 'stock-unchanged');
        return;
    }

    const prefix = percent > 0 ? '+' : '';
    percentElement.textContent = `${prefix}${percent.toFixed(2)}%`;
    percentElement.classList.remove('stock-up', 'stock-down', 'stock-unchanged');
    percentElement.classList.add(percent > 0 ? 'stock-up' : percent < 0 ? 'stock-down' : 'stock-unchanged');
}

function updateMarketBreadth(breadth) {
    if (!breadth) {
        return;
    }

    const up = Number(breadth.up);
    const down = Number(breadth.down);
    const flat = Number(breadth.flat);
    document.getElementById('market-up-count').textContent = Number.isFinite(up) ? up.toLocaleString('zh-CN') : '--';
    document.getElementById('market-down-count').textContent = Number.isFinite(down) ? down.toLocaleString('zh-CN') : '--';
    document.getElementById('market-flat-count').textContent = Number.isFinite(flat) ? flat.toLocaleString('zh-CN') : '--';

    if (Number.isFinite(Number(breadth.timestamp))) {
        const time = new Date(Number(breadth.timestamp));
        document.querySelector('.market-breadth').title = `沪深两市涨跌平家数 · ${time.toLocaleTimeString('zh-CN', { hour12: false })}`;
    }
}

function refreshMarketOverview() {
    if (marketOverviewRequestInFlight) {
        return;
    }

    marketOverviewRequestInFlight = true;
    ipcRenderer.invoke('get-market-overview')
        .then((overview) => {
            if (!overview) {
                return;
            }
            overview.indices.forEach(updateMarketIndex);
            updateMarketBreadth(overview.breadth);
        })
        .catch((error) => {
            console.error('获取大盘行情失败:', error);
        })
        .finally(() => {
            marketOverviewRequestInFlight = false;
        });
}

function getSectorSymbolKey(value) {
    const normalized = String(value || '').trim().toUpperCase();
    const aShare = /^(SH|SZ)(\d{6})$/.exec(normalized);
    if (aShare) {
        return `${aShare[1]}${aShare[2]}`;
    }

    const hkShare = /^(?:HK\.?)?(\d{5})$/.exec(normalized);
    if (hkShare) {
        return `HK${hkShare[1]}`;
    }

    return normalized;
}

function getStockSectorSnapshotKey(symbols) {
    return symbols.map(getSectorSymbolKey).filter(Boolean).sort().join(',');
}

function updateStockSectorDisplay(sectorKey) {
    const sector = stockSectorQuotes.get(sectorKey);
    document.querySelectorAll(`[data-sector-key="${sectorKey}"]`).forEach((element) => {
        element.classList.remove('stock-up', 'stock-down', 'stock-unchanged');

        if (!sector || (!sector.name && !sector.industry)) {
            element.textContent = '';
            element.removeAttribute('title');
            return;
        }

        const boardName = sector.name || sector.industry;
        const hasPercent = sector.percent !== null && sector.percent !== undefined && sector.percent !== '';
        const percent = hasPercent ? Number(sector.percent) : NaN;
        if (!Number.isFinite(percent)) {
            element.textContent = `${boardName} --`;
            element.title = `所属行业板块：${boardName}`;
            return;
        }

        const percentText = `${percent > 0 ? '+' : ''}${percent.toFixed(2)}%`;
        element.textContent = `${boardName} ${percentText}`;
        element.title = `所属行业板块：${boardName} ${percentText}`;
        element.classList.add(percent > 0 ? 'stock-up' : percent < 0 ? 'stock-down' : 'stock-unchanged');
    });
}

function refreshStockSectors() {
    if (stockSectorRequestInFlight) {
        return;
    }

    const requestedCodes = [...codes];
    if (requestedCodes.length === 0) {
        stockSectorQuotes.clear();
        return;
    }

    const requestedSnapshot = getStockSectorSnapshotKey(requestedCodes);
    stockSectorRequestInFlight = true;
    ipcRenderer.invoke('get-stock-sectors', requestedCodes)
        .then((items) => {
            if (getStockSectorSnapshotKey(codes) !== requestedSnapshot) {
                return;
            }

            stockSectorQuotes = new Map(
                (items || [])
                    .filter((item) => item && item.key)
                    .map((item) => [item.key, item])
            );
            document.querySelectorAll('[data-sector-key]').forEach((element) => {
                updateStockSectorDisplay(element.dataset.sectorKey);
            });
        })
        .catch((error) => {
            console.error('获取自选股行业板块失败:', error);
        })
        .finally(() => {
            stockSectorRequestInFlight = false;
            if (getStockSectorSnapshotKey(codes) !== requestedSnapshot) {
                refreshStockSectors();
            }
        });
}

// 存储当前值等于 MA60 的股票信息
let alertedStocks = new Set(); // 使用 Set 来存储已提醒的股票
let alertMessages = []; // 存储待提醒的股票信息

// 更新股票数据
function updateStockData(stock) {
    let apiSymbol = stock['symbol']; // 获取 API 返回的股票代码
    // 将 API 返回的纯数字代码转换为 localStorage 中存储的格式
    let symbol = apiSymbol;
    if (/^\d{5}$/.test(apiSymbol)) {
        // 如果是 5 位数字，转换为 hk 格式
        symbol = 'hk' + apiSymbol;
    }
    console.log(`更新股票数据：API 代码=${apiSymbol}, 存储代码=${symbol}`); // 调试信息
    let tr = document.querySelector(`#table tr td[id^="${symbol}"]`).parentNode; // 获取对应的表格行
    if (!tr) {
        tr = createStockTr(stock); // 如果行不存在，创建新行
    }

    // 获取对应的单元格
    let tdSymbol = tr.querySelector(`td#${symbol}symbol`);
    let tdCurrent = tr.querySelector(`td#${symbol}current`);
    let tdPercent = tr.querySelector(`td#${symbol}percent`);
    let tdProfit = tr.querySelector(`td#${symbol}profit`);
    let tdMA5 = tr.querySelector(`td#${symbol}ma5`);
    let tdMA10 = tr.querySelector(`td#${symbol}ma10`);
    let tdMA20 = tr.querySelector(`td#${symbol}ma20`);

    // 确保股票数据存在
    if (stock) {
        // 更新单元格内容，若数据不存在则显示'N/A'
        tdCurrent.innerHTML = stock['current'] !== undefined ? stock['current'] : 'N/A';
        
        // 更新涨幅百分比并设置颜色
        if (stock['percent'] !== undefined) {
            const percentValue = stock['percent'];
            tdPercent.innerHTML = percentValue + '%';
            
            // 移除旧的颜色类
            tdPercent.classList.remove('stock-up', 'stock-down', 'stock-unchanged');
            
            // 根据涨幅设置颜色类
            if (percentValue > 0) {
                tdPercent.classList.add('stock-up'); // 涨 - 红色
            } else if (percentValue < 0) {
                tdPercent.classList.add('stock-down'); // 跌 - 绿色
            } else {
                tdPercent.classList.add('stock-unchanged'); // 不涨不跌 - 保持原色
            }
        } else {
            tdPercent.innerHTML = 'N/A';
        }
        
        // 更新盈亏显示
        updateProfitDisplay(symbol, stock['current'], tdSymbol, tdProfit);
        
        // 检查当前股价是否触达均线并添加提醒
        checkForAlerts(stock['current'], stock['ma5'], stock['ma10'], stock['ma20'], symbol);
        // 检查提醒价
        checkAlertPrice(stock['current'], symbol);
    }
}

// 更新盈亏显示
function updateProfitDisplay(symbol, currentPrice, tdSymbol, tdProfit) {
    if (!currentPrice || isNaN(currentPrice)) {
        return;
    }

    let nameElement = tdSymbol ? tdSymbol.querySelector('.stock-name') : null;
    if (tdSymbol && !nameElement) {
        nameElement = document.createElement('span');
        nameElement.className = 'stock-name';
        const existingName = tdSymbol.textContent;
        tdSymbol.textContent = '';
        nameElement.textContent = existingName;
        tdSymbol.appendChild(nameElement);
    }
    const stockName = names[codes.indexOf(symbol)] || symbol;
    
    // 获取成本价和持股数
    const costPrice = parseFloat(localStorage.getItem(symbol + '_cost_price'));
    const shares = parseInt(localStorage.getItem(symbol + '_cost_shares'));
    
    console.log(`盈亏检查 ${symbol}: costPrice=${costPrice}, shares=${shares}, currentPrice=${currentPrice}`);
    
    if (!costPrice || !shares) {
        // 没有设置成本价，不显示盈亏
        if (nameElement) {
            nameElement.textContent = stockName;
        }
        return;
    }
    
    // 计算盈亏：(当前价 - 成本价) * 持股数
    const profit = (currentPrice - costPrice) * shares;
    const profitSign = profit >= 0 ? '+' : '';
    const profitClass = profit >= 0 ? 'profit-up' : 'profit-down';
    
    console.log(`盈亏计算 ${symbol}: profit=${profit}, class=${profitClass}`);
    
    // 更新股票名称显示，格式：股票名称 (+/-盈亏)
    if (nameElement) {
        nameElement.textContent = stockName;
        const profitElement = document.createElement('span');
        profitElement.className = `profit-display ${profitClass}`;
        profitElement.textContent = `(${profitSign}${profit.toFixed(0)})`;
        nameElement.appendChild(profitElement);
        console.log(`已更新盈亏显示：${nameElement.textContent}`);
    }
}

// 检查是否触达均线并添加提醒
function checkForAlerts(currentPrice, ma5, ma10, ma20, symbol) {
    if (currentPrice !== undefined) {
        // 检查 5 日均线
        if (ma5 !== undefined && (currentPrice >= ma5 * 0.99 && currentPrice <= ma5 * 1.01)) {
            alert(`股票 ${symbol} 的股价触达 5 日均线：${ma5}`); // 提醒用户
        }
        // 检查 10 日均线
        if (ma10 !== undefined && (currentPrice >= ma10 * 0.99 && currentPrice <= ma10 * 1.01)) {
            alert(`股票 ${symbol} 的股价触达 10 日均线：${ma10}`); // 提醒用户
        }
        // 检查 20 日均线
        if (ma20 !== undefined && (currentPrice >= ma20 * 0.99 && currentPrice <= ma20 * 1.01)) {
            alert(`股票 ${symbol} 的股价触达 20 日均线：${ma20}`); // 提醒用户
        }
    }
}

// 在每次更新后检查并展示弹窗
function checkAndShowAlerts() {
    if (alertMessages.length > 0) {
        alert(alertMessages.join('\n'));
        alertMessages = []; // 清空数组
    }
}

// 定义计算 MA60 的时间间隔（以毫秒为单位）
const interval = 30 * 60 * 1000; // 30 分钟
const tradingHours = {
    morning: { start: '09:30', end: '11:30' },
    afternoon: { start: '13:00', end: '15:00' }
};

// 检查当前时间是否在交易时间内
function isMarketOpen() {
    const now = new Date();
    const currentDay = now.getDay(); // 0: 星期日，1: 星期一，..., 6: 星期六
    const currentTime = now.toTimeString().slice(0, 5); // 获取当前时间 HH:MM

    // 检查是否是工作日
    if (currentDay === 0 || currentDay === 6) {
        return false; // 周末不交易
    }

    // 检查是否在上午或下午的交易时间内
    return (currentTime >= tradingHours.morning.start && currentTime <= tradingHours.morning.end) ||
           (currentTime >= tradingHours.afternoon.start && currentTime <= tradingHours.afternoon.end);
}

// 计算 MA 值
function calculateMAForAll() {
    if (codes.length > 0) {
        codes.forEach(symbol => {
            calculateAndUpdateMA60(symbol); // 计算并更新 MA
        });
    }
}

// 启动时立即计算一次 MA
calculateMAForAll();

// 启动时设置第一个计算时间
function startMACalculation() {
    // 每隔 30 分钟计算 MA
    setInterval(() => {
        if (isMarketOpen()) {
            calculateMAForAll(); // 在交易时间内计算 MA
        }
    }, interval);
}

// 启动计算
startMACalculation();

// 每 3 秒同步刷新大盘和自选股数据
setInterval(() => {
    if (isMarketOpen()) {
        refreshMarketOverview();
        if (codes.length > 0) {
            getStockData(false, codes.join(',')); // 获取股票数据
            refreshStockSectors();
        }
    }
}, REALTIME_REFRESH_INTERVAL);

// 获取股票数据
function getStockData(needCreate, symbols) {
    // 处理港股代码格式转换（雪球 API 格式）
    let xueqiuSymbols = symbols.split(',').map(symbol => {
        if (symbol.startsWith('hk') || symbol.startsWith('HK')) {
            // 港股代码转换：雪球 API 只需要纯数字代码
            // hk00700 -> 00700
            // HK00700 -> 00700
            // HK.00700 -> 00700
            if (symbol.startsWith('hk')) {
                return symbol.substring(2); // 移除 'hk' 前缀
            } else if (symbol.startsWith('HK.')) {
                return symbol.substring(3); // 移除 'HK.' 前缀
            } else if (symbol.startsWith('HK')) {
                return symbol.substring(2); // 移除 'HK' 前缀
            }
            return symbol;
        }
        return symbol; // A 股代码保持不变
    }).join(',');
    
    console.log(`雪球 API 请求代码：${xueqiuSymbols} (原始代码：${symbols})`);
    fetch('https://stock.xueqiu.com/v5/stock/realtime/quotec.json?symbol=' + xueqiuSymbols)
        .then((response) => {
            if (!response.ok) {
                throw new Error('网络响应不正常');
            }
            return response.json();
        })
        .then((json) => {
            console.log('雪球 API 响应:', json); // 调试信息
            let length = json.data.length;
            console.log(`获取到 ${length} 条股票数据`); // 调试信息
            for (let i = 0; i < length; i++) {
                const stock = json.data[i];
                console.log(`处理股票数据:`, stock); // 调试信息
                if (needCreate) {
                    console.log(`创建股票行：${stock.symbol}`); // 调试信息
                    createStockTr(stock);
                }
                updateStockData(stock);
                // 计算并更新 MA 值（传入当前价格用于计算）
                calculateAndUpdateMA60(stock.symbol, stock.current);
            }
        })
        .catch((error) => {
            console.error('获取股票数据失败:', error);
        });
}

// 使用新浪 API 获取 K 线数据，然后手动计算 MA5, MA10, MA20
function getTencentKLineData(symbol, currentPrice) {
    // 处理代码格式转换 - 新浪 API 格式
    let apiSymbol = symbol;
    if (symbol.startsWith('HK') || symbol.startsWith('hk')) {
        // 港股：新浪使用 rt_hk 前缀 + 5 位数字
        if (symbol.startsWith('HK.')) {
            apiSymbol = 'rt_hk' + symbol.substring(3);
        } else if (symbol.startsWith('hk')) {
            apiSymbol = 'rt_hk' + symbol.substring(2);
        } else {
            apiSymbol = 'rt_hk' + symbol.substring(2);
        }
    } else if (symbol.startsWith('SH')) {
        // A 股上海：新浪使用 sh 前缀
        apiSymbol = 'sh' + symbol.substring(2);
    } else if (symbol.startsWith('SZ')) {
        // A 股深圳：新浪使用 sz 前缀
        apiSymbol = 'sz' + symbol.substring(2);
    }
    
    // 新浪 K 线 API: scale=240 表示日线
    // 注意：新浪 API 对于 A 股和港股有不同的接口
    const isHK = symbol.startsWith('HK') || symbol.startsWith('hk');
    const url = isHK 
        ? `https://quote.sina.cn/cn/api/json_v2.php/CN_MarketDataService.getKLineData?symbol=${apiSymbol}&scale=240&ma=20&datalen=60`
        : `https://quotes.sina.cn/cn/api/json_v2.php/CN_MarketDataService.getKLineData?symbol=${apiSymbol}&scale=240&ma=20&datalen=60`;
    
    console.log(`新浪 API 请求 URL: ${url} (原始代码：${symbol})`);
    
    return fetch(url)
        .then(response => {
            if (!response.ok) {
                throw new Error('请求失败');
            }
            return response.json();
        })
        .then(klineArray => {
            console.log(`新浪 API 响应数据长度:`, klineArray.length);
            
            if (klineArray.length < 20) {
                console.log(`数据不足以计算均线，需要至少 20 条数据，实际只有${klineArray.length}条`);
                return { ma5: null, ma10: null, ma20: null };
            }
            
            // 新浪 K 线数据格式：{day: "2024-01-01", open: "10.00", high: "11.00", low: "9.50", close: "10.50", volume: "1000000"}
            // 数据是从旧到新排列的，所以最后一条是最新的
            // 均线计算需要包含当天（如果当天有交易）
            const closePrices = klineArray.map(item => parseFloat(item.close));
            
            // 如果当前价格存在，说明当天有交易，需要将当前价格作为最新收盘价加入计算
            // 判断最后一条 K 线是否是今天的，如果不是则添加当前价格
            const today = new Date();
            const todayStr = today.toISOString().slice(0, 10);
            const lastKline = klineArray[klineArray.length - 1];
            const lastDate = lastKline ? lastKline.day : null;
            
            console.log(`${symbol} 最后一条 K 线日期：${lastDate}, 今天：${todayStr}`);
            
            // 如果最后一条 K 线不是今天的，说明今天没有收盘数据，需要用当前价格补充
            if (lastDate !== todayStr && currentPrice !== undefined && currentPrice !== null) {
                console.log(`${symbol} 使用当前价格 ${currentPrice} 作为今日收盘价`);
                closePrices.push(parseFloat(currentPrice));
            }
            
            // 取最近的数据（数组末尾是最新的）
            const recent5 = closePrices.slice(-5);
            const recent10 = closePrices.slice(-10);
            const recent20 = closePrices.slice(-20);
            
            console.log(`${symbol} 最近 5 天收盘价：`, recent5);
            console.log(`${symbol} 最近 10 天收盘价：`, recent10);
            console.log(`${symbol} 最近 20 天收盘价：`, recent20);
            
            // 计算 MA5：取最近 5 天收盘价的平均值
            const ma5 = recent5.reduce((a, b) => a + b, 0) / 5;
            // 计算 MA10：取最近 10 天收盘价的平均值
            const ma10 = recent10.reduce((a, b) => a + b, 0) / 10;
            // 计算 MA20：取最近 20 天收盘价的平均值
            const ma20 = recent20.reduce((a, b) => a + b, 0) / 20;
            
            console.log(`${symbol} 均线计算：MA5=${ma5.toFixed(2)} (和=${recent5.reduce((a,b)=>a+b,0).toFixed(2)}), MA10=${ma10.toFixed(2)} (和=${recent10.reduce((a,b)=>a+b,0).toFixed(2)}), MA20=${ma20.toFixed(2)} (和=${recent20.reduce((a,b)=>a+b,0).toFixed(2)})`);
            return { 
                ma5: Math.round(ma5 * 100) / 100, 
                ma10: Math.round(ma10 * 100) / 100, 
                ma20: Math.round(ma20 * 100) / 100 
            };
        })
        .catch(error => {
            console.error(`新浪 API 请求失败 (${symbol}):`, error);
            return { ma5: null, ma10: null, ma20: null };
        });
}

// 使用新浪 API 获取 MA5, MA10, MA20 数据
function calculateAndUpdateMA60(symbol, currentPrice) {
    getTencentKLineData(symbol, currentPrice)
        .then(maData => {
            const maList = [maData.ma5, maData.ma10, maData.ma20];
            const scales = [5, 10, 20];
            updateMA60InTable(symbol, maList, scales);
        });
}

// 更新表格中的均线值
function updateMA60InTable(symbol, maList, scales) {
    console.log(`更新${symbol}的均线数据:`, maList, '对应周期:', scales);
    maList.forEach((maValue, index) => {
        if (maValue !== null) {
            const scale = scales[index];
            const tdMA = document.getElementById(`${symbol}ma${scale}`);
            console.log(`查找元素 ID: ${symbol}ma${scale}, 找到元素:`, tdMA);
            if (tdMA) {
                const currentValue = parseFloat(tdMA.innerHTML) || null;
                const newValue = parseFloat(maValue.toFixed(2));
                
                // 只有当新值与当前值不同时才更新
                if (currentValue === null || newValue !== currentValue) {
                    tdMA.innerHTML = newValue.toFixed(2);
                    console.log(`更新${symbol}的${scale}日均线为:`, newValue.toFixed(2));
                }
            } else {
                console.log(`未找到元素：${symbol}ma${scale}`);
            }
        }
    });
}

// 获取输入框元素
let input = document.getElementById('input');
let inputVisible = false;

function addStocksFromCommand(keys) {
    console.log('解析输入命令:', keys); // 调试信息
    let isHeld = keys.includes('h'); // 检查是否有 'h'
    // 判断最后一个参数是否为浮点数（提醒价）
    let lastParam = keys[keys.length - 1];
    let alertPrice = null;
    if (!isNaN(parseFloat(lastParam)) && isFinite(lastParam)) {
        alertPrice = parseFloat(lastParam);
    }
    // 处理参数
    let startIdx = 1;
    let endIdx = keys.length - (alertPrice !== null ? 1 : 0) - (isHeld ? 1 : 0);
    console.log(`参数处理：startIdx=${startIdx}, endIdx=${endIdx}, isHeld=${isHeld}, alertPrice=${alertPrice}`); // 调试信息
    for (let i = startIdx; i < endIdx - 1; i += 2) {
        let name = keys[i];
        let code = keys[i + 1];
        console.log(`处理股票：name=${name}, code=${code}`); // 调试信息
        console.log(`条件检查：name=${name}, code=${code}, name 存在=${!!name}, code 存在=${!!code}`); // 调试信息
        if (name && code) {
            console.log('进入条件分支'); // 调试信息
            let index = codes.indexOf(code);
            console.log(`查找股票代码 ${code} 的索引：${index}`); // 调试信息
            console.log(`索引判断：index=${index}, index === -1 = ${index === -1}`); // 调试信息
            if (index === -1) {
                // 如果股票不在列表中，添加股票
                console.log(`添加新股票：${name} (${code})`); // 调试信息
                names.push(name);
                codes.push(code);
                if (isHeld) {
                    localStorage.setItem(code + '_held', 'true'); // 标记为持仓股票
                }
                if (alertPrice !== null) {
                    localStorage.setItem(code + '_alert_price', alertPrice);
                }
                console.log(`调用 getStockData 获取数据：${code}`); // 调试信息
                getStockData(true, code);
            } else {
                console.log(`股票 ${code} 已存在，强制刷新数据`); // 调试信息
                if (isHeld) {
                    localStorage.setItem(code + '_held', 'true');
                    updateStockRowHighlight(code);
                }
                if (alertPrice !== null) {
                    localStorage.setItem(code + '_alert_price', alertPrice);
                }
                // 强制刷新现有股票数据
                getStockData(true, code);
            }
        }
    }
}

// 监听输入框的键盘事件
input.addEventListener('keydown', (e) => {
    if (e.key == "Enter") {
        let value = e.target.value;
        console.log('输入框值:', value); // 调试信息
        let keys = value.trim().split(/\s+/);
        if (keys[0] == 'add' && keys.length > 2) {
            const marketIndex = findMarketIndexConfig(keys[2]);
            if (marketIndex) {
                setMarketIndexVisible(marketIndex, true);
            } else {
                addStocksFromCommand(keys);
                refreshStockSectors();
            }
            sortTableByHeldStatus();
        } else if (keys[0] == 'remove' && keys.length > 1) {
            const marketIndex = findMarketIndexConfig(keys[1]);
            if (marketIndex) {
                setMarketIndexVisible(marketIndex, false);
            } else {
                let index = names.indexOf(keys[1]);
                if (index !== -1) {
                    let code = codes[index];
                    names.splice(index, 1);
                    codes.splice(index, 1);
                    
                    // 通过股票代码查找并删除对应的表格行
                    let targetRow = document.querySelector(`#table tr td[id^="${code}"]`);
                    if (targetRow) {
                        targetRow.parentNode.remove();
                    }
                    
                    // 移除相关 localStorage
                    localStorage.removeItem(code + '_alert_price');
                    localStorage.removeItem(code + '_alerted');
                    localStorage.removeItem(code + '_held'); // 清理持仓标记
                    
                    getStockData(false, codes.join(','));
                    refreshStockSectors();
                }
            }
        } else if (keys[0] == 'clear') {
            names = [];
            codes = [];
            let table = document.getElementById('table');
            for (let i = table.rows.length - 1; i > 0; i--) {
                if (table.rows[i].dataset.marketIndex !== 'true') {
                    table.deleteRow(i);
                }
            }
            // 清除所有提醒价和已提醒标记
            Object.keys(localStorage).forEach(key => {
                if (key.endsWith('_alert_price') || key.endsWith('_alerted')) {
                    localStorage.removeItem(key);
                }
            });
            getStockData(false, codes.join(','));
            refreshStockSectors();
        }
        localStorage.setItem('codes', codes.join(','));
        localStorage.setItem('names', names.join(','));
        e.target.value = '';
    }
});

function updateStockRowHighlight(symbol) {
    let tr = document.querySelector(`#table tr td[id^="${symbol}"]`).parentNode;
    if (localStorage.getItem(symbol + '_held') === 'true') {
        tr.classList.add('held-stock'); // 添加高亮样式
    } else {
        tr.classList.remove('held-stock'); // 移除高亮样式
    }
}

function sortTableByHeldStatus() {
    let table = document.getElementById('table');
    let rows = Array.from(table.querySelectorAll('tr')).slice(1); // 跳过表头
    let marketIndexRows = rows.filter(row => row.dataset.marketIndex === 'true');
    let heldRows = rows.filter(row => row.classList.contains('held-stock'));
    let nonHeldRows = rows.filter(row => row.dataset.marketIndex !== 'true' && !row.classList.contains('held-stock'));

    // 清空表格
    while (table.rows.length > 1) {
        table.deleteRow(1);
    }

    // 指数行固定在最上方，其后是高亮股票和普通股票
    marketIndexRows.forEach(row => table.appendChild(row));
    heldRows.forEach(row => table.appendChild(row));
    nonHeldRows.forEach(row => table.appendChild(row));
}

function createStockTr(stock) {
    let apiSymbol = stock['symbol']; // 获取 API 返回的股票代码
    // 将 API 返回的纯数字代码转换为 localStorage 中存储的格式
    let symbol = apiSymbol;
    if (/^\d{5}$/.test(apiSymbol)) {
        // 如果是 5 位数字，转换为 hk 格式
        symbol = 'hk' + apiSymbol;
    }
    let index = codes.indexOf(symbol);
    let stockName = names[index];
    console.log(`创建股票行：API 代码=${apiSymbol}, 存储代码=${symbol}, index=${index}, stockName=${stockName}`); // 调试信息
    let tr = document.createElement('tr');

    let tdSymbol = document.createElement('td');
    tdSymbol.setAttribute('id', symbol + 'symbol');
    tdSymbol.className = 'tdStart stock-name-cell';

    const nameElement = document.createElement('span');
    nameElement.className = 'stock-name';
    nameElement.textContent = stockName || symbol;

    const sectorElement = document.createElement('span');
    sectorElement.className = 'stock-sector';
    sectorElement.dataset.sectorKey = getSectorSymbolKey(symbol);

    tdSymbol.appendChild(nameElement);
    tdSymbol.appendChild(sectorElement);

    let tdCurrent = document.createElement('td');
    tdCurrent.setAttribute('id', symbol + 'current');
    tdCurrent.className = 'tdCenter';

    let tdPercent = document.createElement('td');
    tdPercent.setAttribute('id', symbol + 'percent');
    tdPercent.className = 'tdCenter';

    // 创建 MA5, MA10, MA20 单元格
    let tdMA5 = document.createElement('td');
    tdMA5.setAttribute('id', symbol + 'ma5');
    tdMA5.className = 'tdEnd col-10';

    let tdMA10 = document.createElement('td');
    tdMA10.setAttribute('id', symbol + 'ma10');
    tdMA10.className = 'tdEnd col-20';

    let tdMA20 = document.createElement('td');
    tdMA20.setAttribute('id', symbol + 'ma20');
    tdMA20.className = 'tdEnd col-60';

    tr.appendChild(tdSymbol);
    tr.appendChild(tdCurrent);
    tr.appendChild(tdPercent);
    tr.appendChild(tdMA5);  // 添加 MA5 单元格
    tr.appendChild(tdMA10); // 添加 MA10 单元格
    tr.appendChild(tdMA20); // 添加 MA20 单元格

    document.getElementById('table').appendChild(tr);
    updateStockSectorDisplay(sectorElement.dataset.sectorKey);
    return tr;
}

// 初始化界面边界
function initBounds(){
    let width =localStorage.getItem('width')
    let height =localStorage.getItem('height')
    if(width == null || width == ''){
        width = 300;
    }else
        width = Number.parseInt(width)
    if(height == null || height == ''){
        height = 360;
    }else
        height = Number.parseInt(height )
    
    ipcRenderer.send('content-bounds', {
        width:width,
        height:height,
    })

    ipcRenderer.on('save-content-bounds', (event, arg) => {
        console.log(arg) 
        localStorage.setItem('width',arg.width)
        localStorage.setItem('height',arg.height)
    })
}

// 监听全局键盘事件，用于切换输入框的显示隐藏
window.addEventListener('keyup', (event)=>{
    if(event.key == 'Alt'){
        console.log('输入命令')
        input.style.visibility = inputVisible  ? 'hidden':'visible'
        inputVisible = !inputVisible;
    }
}, true)

// 均线显示/隐藏切换功能
let maVisible = true;
const maToggleButton = document.getElementById('ma-toggle');
const body = document.body;

if (maToggleButton) {
    maToggleButton.addEventListener('click', () => {
        maVisible = !maVisible;
        if (maVisible) {
            body.classList.remove('hide-ma');
            maToggleButton.classList.remove('ma-off');
        } else {
            body.classList.add('hide-ma');
            maToggleButton.classList.add('ma-off');
        }
        localStorage.setItem('ma_visible', maVisible ? 'true' : 'false');
    });

    // 从 localStorage 恢复均线显示状态
    const savedMaVisible = localStorage.getItem('ma_visible');
    if (savedMaVisible !== null) {
        maVisible = savedMaVisible === 'true';
        if (!maVisible) {
            body.classList.add('hide-ma');
            maToggleButton.classList.add('ma-off');
        }
    }
}

// 主题切换功能（深色/浅色模式）
let darkMode = false;
const themeToggleButton = document.getElementById('theme-toggle');

if (themeToggleButton) {
    themeToggleButton.addEventListener('click', () => {
        darkMode = !darkMode;
        if (darkMode) {
            body.classList.add('dark-mode');
            themeToggleButton.textContent = '☀️';
        } else {
            body.classList.remove('dark-mode');
            themeToggleButton.textContent = '🌙';
        }
        localStorage.setItem('dark_mode', darkMode ? 'true' : 'false');
        ipcRenderer.send('set-titlebar-theme', darkMode);
    });

    // 从 localStorage 恢复主题状态
    const savedDarkMode = localStorage.getItem('dark_mode');
    if (savedDarkMode !== null) {
        darkMode = savedDarkMode === 'true';
        if (darkMode) {
            body.classList.add('dark-mode');
            themeToggleButton.textContent = '☀️';
        }
    }
    ipcRenderer.send('set-titlebar-theme', darkMode);
}

// 字体大小调整功能 - 使用 setTimeout 确保 DOM 已加载
let fontSize = parseFloat(localStorage.getItem('font_size')) || 10;

function updateFontSize() {
    const table = document.getElementById('table');
    const marketOverview = document.getElementById('market-overview');
    if (table) {
        table.style.fontSize = fontSize + 'px';
    }
    if (marketOverview) {
        marketOverview.style.fontSize = `${Math.max(6, Math.round(fontSize * 0.85 * 10) / 10)}px`;
    }
    localStorage.setItem('font_size', fontSize);
    console.log('字体大小已更新:', fontSize);
}

// 等待 DOM 加载完成后再绑定事件
setTimeout(() => {
    const fontDecreaseButton = document.getElementById('font-decrease');
    const fontIncreaseButton = document.getElementById('font-increase');

    console.log('找到按钮:', fontDecreaseButton, fontIncreaseButton);

    if (fontDecreaseButton) {
        fontDecreaseButton.addEventListener('click', (e) => {
            e.preventDefault();
            e.stopPropagation();
            if (fontSize > 6) {
                fontSize -= 1;
                updateFontSize();
            }
        });
    }

    if (fontIncreaseButton) {
        fontIncreaseButton.addEventListener('click', (e) => {
            e.preventDefault();
            e.stopPropagation();
            if (fontSize < 20) {
                fontSize += 1;
                updateFontSize();
            }
        });
    }

    // 初始化字体大小
    updateFontSize();
}, 100);

// ============ 右键菜单和提醒价功能 ============

let currentRightClickSymbol = null; // 当前右键选中的股票代码
let currentRightClickName = null; // 当前右键选中的股票名称
const contextMenu = document.getElementById('context-menu');
const alertPriceModal = document.getElementById('alert-price-modal');
const alertStockNameLabel = document.getElementById('alert-stock-name');
const alertStockCodeInput = document.getElementById('alert-stock-code');
const alertPriceInput = document.getElementById('alert-price-input');
const alertCancelBtn = document.getElementById('alert-cancel');
const alertConfirmBtn = document.getElementById('alert-confirm');

// ============ 成本价功能 ============

const costPriceModal = document.getElementById('cost-price-modal');
const costStockNameLabel = document.getElementById('cost-stock-name');
const costStockCodeInput = document.getElementById('cost-stock-code');
const costPriceInput = document.getElementById('cost-price-input');
const costSharesInput = document.getElementById('cost-shares-input');
const costCancelBtn = document.getElementById('cost-cancel');
const costConfirmBtn = document.getElementById('cost-confirm');

// ============ 删除股票功能 ============

const removeConfirmModal = document.getElementById('remove-confirm-modal');
const removeStockNameLabel = document.getElementById('remove-stock-name');
const removeCancelBtn = document.getElementById('remove-cancel');
const removeConfirmBtn = document.getElementById('remove-confirm');

// 点击右键菜单中的"删除股票"选项
document.getElementById('context-remove-stock').addEventListener('click', () => {
    if (currentRightClickSymbol) {
        // 显示确认弹窗
        removeStockNameLabel.textContent = `${currentRightClickName} (${currentRightClickSymbol})`;
        removeConfirmModal.classList.add('show');
    }
    contextMenu.style.display = 'none';
});

// 删除取消按钮
if (removeCancelBtn) {
    removeCancelBtn.addEventListener('click', () => {
        removeConfirmModal.classList.remove('show');
        currentRightClickSymbol = null;
        currentRightClickName = null;
    });
}

// 删除确认按钮
if (removeConfirmBtn) {
    removeConfirmBtn.addEventListener('click', () => {
        confirmRemoveStock();
    });
}

// 删除弹窗中按回车确认
if (removeConfirmBtn) {
    removeConfirmBtn.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') {
            confirmRemoveStock();
        }
    });
}

// 点击删除弹窗背景关闭
if (removeConfirmModal) {
    removeConfirmModal.addEventListener('click', (e) => {
        if (e.target === removeConfirmModal) {
            removeConfirmModal.classList.remove('show');
            currentRightClickSymbol = null;
            currentRightClickName = null;
        }
    });
}

// 确认删除股票
function confirmRemoveStock() {
    if (!currentRightClickSymbol) {
        alert('未选择股票');
        return;
    }
    
    const symbol = currentRightClickSymbol;
    const name = currentRightClickName;
    
    // 从数组中移除
    const index = codes.indexOf(symbol);
    if (index !== -1) {
        names.splice(index, 1);
        codes.splice(index, 1);
        
        // 删除表格行
        const targetRow = document.querySelector(`#table tr td[id^="${symbol}"]`);
        if (targetRow) {
            targetRow.parentNode.remove();
        }
        
        // 移除相关 localStorage
        localStorage.removeItem(symbol + '_alert_price');
        localStorage.removeItem(symbol + '_alerted');
        localStorage.removeItem(symbol + '_held');
        localStorage.removeItem(symbol + '_cost_price');
        localStorage.removeItem(symbol + '_cost_shares');
        
        // 更新 localStorage
        localStorage.setItem('codes', codes.join(','));
        localStorage.setItem('names', names.join(','));
        refreshStockSectors();
        
        console.log(`已删除股票：${name} (${symbol})`);
    }
    
    // 关闭弹窗
    removeConfirmModal.classList.remove('show');
    currentRightClickSymbol = null;
    currentRightClickName = null;
}

// 点击右键菜单中的"设置成本价"选项
document.getElementById('context-add-cost').addEventListener('click', () => {
    if (currentRightClickSymbol) {
        // 获取已有的成本价和持股数
        const existingCost = localStorage.getItem(currentRightClickSymbol + '_cost_price');
        const existingShares = localStorage.getItem(currentRightClickSymbol + '_cost_shares');
        
        // 显示弹窗
        costStockNameLabel.textContent = `股票：${currentRightClickName}`;
        costStockCodeInput.value = currentRightClickSymbol;
        costPriceInput.value = existingCost || '';
        costSharesInput.value = existingShares || '';
        costPriceModal.classList.add('show');
        costPriceInput.focus();
    }
    contextMenu.style.display = 'none';
});

// 成本价取消按钮
if (costCancelBtn) {
    costCancelBtn.addEventListener('click', () => {
        costPriceModal.classList.remove('show');
        currentRightClickSymbol = null;
        currentRightClickName = null;
    });
}

// 成本价确认按钮
if (costConfirmBtn) {
    costConfirmBtn.addEventListener('click', () => {
        saveCostPrice();
    });
}

// 成本价弹窗中按回车确认
if (costPriceInput) {
    costPriceInput.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') {
            saveCostPrice();
        }
    });
}

// 点击成本价弹窗背景关闭
if (costPriceModal) {
    costPriceModal.addEventListener('click', (e) => {
        if (e.target === costPriceModal) {
            costPriceModal.classList.remove('show');
            currentRightClickSymbol = null;
            currentRightClickName = null;
        }
    });
}

// 保存成本价
function saveCostPrice() {
    const costPrice = costPriceInput.value.trim();
    const shares = costSharesInput.value.trim();
    
    if (!costPrice || isNaN(parseFloat(costPrice))) {
        alert('请输入有效的成本价');
        return;
    }
    
    if (!shares || isNaN(parseInt(shares))) {
        alert('请输入有效的持股数');
        return;
    }
    
    if (!currentRightClickSymbol) {
        alert('未选择股票');
        return;
    }
    
    // 保存成本价和持股数到 localStorage
    localStorage.setItem(currentRightClickSymbol + '_cost_price', costPrice);
    localStorage.setItem(currentRightClickSymbol + '_cost_shares', shares);
    
    console.log(`已设置 ${currentRightClickName} (${currentRightClickSymbol}) 的成本价为 ${costPrice}, 持股数 ${shares}`);
    
    // 关闭弹窗
    costPriceModal.classList.remove('show');
    currentRightClickSymbol = null;
    currentRightClickName = null;
}

// ============ 铃铛图标和提醒价列表功能 ============

const alertBellBtn = document.getElementById('alert-bell');
const alertListModal = document.getElementById('alert-list-modal');
const alertListContent = document.getElementById('alert-list-content');
const alertListCloseBtn = document.getElementById('alert-list-close');
const alertListSaveBtn = document.getElementById('alert-list-save');

// 存储待删除的提醒价
let pendingDeleteAlerts = [];

// 点击铃铛图标显示提醒价列表
if (alertBellBtn) {
    alertBellBtn.addEventListener('click', () => {
        showAlertList();
    });
}

// 关闭提醒价列表
if (alertListCloseBtn) {
    alertListCloseBtn.addEventListener('click', () => {
        alertListModal.classList.remove('show');
        pendingDeleteAlerts = []; // 清空待删除列表
    });
}

// 保存删除操作
if (alertListSaveBtn) {
    alertListSaveBtn.addEventListener('click', () => {
        saveDeleteAlerts();
    });
}

// 点击弹窗背景关闭
if (alertListModal) {
    alertListModal.addEventListener('click', (e) => {
        if (e.target === alertListModal) {
            alertListModal.classList.remove('show');
            pendingDeleteAlerts = []; // 清空待删除列表
        }
    });
}

// 显示提醒价列表
function showAlertList() {
    const alertList = [];
    // 不要重置 pendingDeleteAlerts，保留之前的删除标记
    
    // 遍历 localStorage 查找所有设置了提醒价的股票
    Object.keys(localStorage).forEach(key => {
        if (key.endsWith('_alert_price')) {
            const symbol = key.replace('_alert_price', '');
            const price = localStorage.getItem(key);
            const idx = codes.indexOf(symbol);
            const name = names[idx] || symbol;
            alertList.push({ symbol, name, price });
        }
    });
    
    // 生成列表 HTML
    if (alertList.length === 0) {
        alertListContent.innerHTML = '<div style="text-align: center; color: #999; padding: 20px;">暂无设置提醒价的股票</div>';
    } else {
        let html = '<div id="alert-list-items" style="display: flex; flex-direction: column; gap: 8px;">';
        alertList.forEach(item => {
            const isPendingDelete = pendingDeleteAlerts.includes(item.symbol);
            const bgColor = isPendingDelete ? '#ffcccc' : (darkMode ? '#3a3a3a' : '#f5f5f5');
            const textColor = isPendingDelete ? '#999' : (darkMode ? '#fff' : '#333');
            const strikeStyle = isPendingDelete ? 'text-decoration: line-through; opacity: 0.6;' : '';
            html += `
                <div class="alert-item" style="display: flex; justify-content: space-between; align-items: center; padding: 8px; background: ${bgColor}; border-radius: 4px; ${strikeStyle}" data-symbol="${item.symbol}">
                    <div style="flex: 1;">
                        <div style="font-weight: bold; font-size: 12px; color: ${textColor};">${item.name}</div>
                        <div style="font-size: 10px; color: ${darkMode ? '#aaa' : '#666'};">${item.symbol}</div>
                    </div>
                    <div style="display: flex; align-items: center; gap: 10px;">
                        <div style="font-size: 12px; color: ${darkMode ? '#6db3ff' : '#007bff'};">提醒价：¥${item.price}</div>
                        <button class="remove-btn" data-symbol="${item.symbol}" style="width: 24px; height: 24px; border: none; border-radius: 50%; background: #ff4444; color: white; cursor: pointer; font-size: 16px; line-height: 1; display: flex; align-items: center; justify-content: center;">−</button>
                    </div>
                </div>
            `;
        });
        html += '</div>';
        alertListContent.innerHTML = html;
        
        // 使用事件委托绑定到 alertListContent 上
        alertListContent.onclick = function(e) {
            const btn = e.target.closest('.remove-btn');
            if (btn) {
                e.stopPropagation();
                const symbol = btn.getAttribute('data-symbol');
                console.log('点击删除按钮:', symbol);
                toggleDeleteAlert(symbol);
            }
        };
    }
    
    // 显示弹窗
    alertListModal.classList.add('show');
}

// 切换删除标记
function toggleDeleteAlert(symbol) {
    const index = pendingDeleteAlerts.indexOf(symbol);
    if (index === -1) {
        pendingDeleteAlerts.push(symbol);
    } else {
        pendingDeleteAlerts.splice(index, 1);
    }
    // 重新渲染列表
    showAlertList();
}

// 保存删除操作
function saveDeleteAlerts() {
    pendingDeleteAlerts.forEach(symbol => {
        localStorage.removeItem(symbol + '_alert_price');
        localStorage.removeItem(symbol + '_alerted');
        console.log(`已移除 ${symbol} 的提醒价`);
    });
    
    if (pendingDeleteAlerts.length > 0) {
        alert(`已移除 ${pendingDeleteAlerts.length} 个提醒价`);
    }
    
    alertListModal.classList.remove('show');
    pendingDeleteAlerts = [];
}

// 监听表格行的右键点击事件
document.getElementById('table').addEventListener('contextmenu', (e) => {
    e.preventDefault();
    e.stopPropagation();
    
    // 查找最近的 tr 元素
    const tr = e.target.closest('tr');
    if (!tr || tr.rowIndex === 0 || tr.dataset.marketIndex === 'true') {
        // 表头和固定指数行不显示股票操作菜单
        contextMenu.style.display = 'none';
        return;
    }
    
    // 获取股票代码
    const tdSymbol = tr.querySelector('td[id$="current"]');
    if (!tdSymbol) {
        contextMenu.style.display = 'none';
        return;
    }
    
    const symbolId = tdSymbol.id; // 例如 "hk00700current"
    // 从 ID 中提取股票代码（移除 "current" 后缀）
    currentRightClickSymbol = symbolId.replace('current', '');
    
    // 获取股票名称
    const tdName = tr.querySelector('td.tdStart');
    currentRightClickName = tdName
        ? (tdName.querySelector('.stock-name')?.textContent || tdName.textContent)
        : currentRightClickSymbol;
    
    console.log(`右键点击股票：${currentRightClickName} (${currentRightClickSymbol})`);
    
    // 获取菜单实际尺寸
    contextMenu.style.display = 'block';
    const menuRect = contextMenu.getBoundingClientRect();
    const menuWidth = menuRect.width;
    const menuHeight = menuRect.height;
    
    const viewportWidth = window.innerWidth;
    const viewportHeight = window.innerHeight;
    
    let left = e.clientX;
    let top = e.clientY;
    
    // 检查右侧是否超出，如果超出则向左显示
    if (left + menuWidth > viewportWidth) {
        left = viewportWidth - menuWidth - 5; // 留 5px 边距
    }
    
    // 检查底部是否超出，如果超出则向上显示
    if (top + menuHeight > viewportHeight) {
        top = viewportHeight - menuHeight - 5; // 留 5px 边距
    }
    
    // 确保不会超出左边界
    if (left < 5) {
        left = 5;
    }
    
    // 确保不会超出上边界
    if (top < 5) {
        top = 5;
    }
    
    contextMenu.style.left = left + 'px';
    contextMenu.style.top = top + 'px';
    
    return false;
});

// 点击其他地方时隐藏右键菜单
document.addEventListener('click', () => {
    contextMenu.style.display = 'none';
});

// 点击右键菜单中的"设置提醒价"选项
document.getElementById('context-add-alert').addEventListener('click', () => {
    if (currentRightClickSymbol) {
        // 显示弹窗
        alertStockNameLabel.textContent = `股票：${currentRightClickName}`;
        alertStockCodeInput.value = currentRightClickSymbol;
        alertPriceInput.value = '';
        alertPriceModal.classList.add('show');
        alertPriceInput.focus();
    }
    contextMenu.style.display = 'none';
});

// 取消按钮
if (alertCancelBtn) {
    alertCancelBtn.addEventListener('click', () => {
        alertPriceModal.classList.remove('show');
        currentRightClickSymbol = null;
        currentRightClickName = null;
    });
}

// 确认按钮
if (alertConfirmBtn) {
    alertConfirmBtn.addEventListener('click', () => {
        saveAlertPrice();
    });
}

// 弹窗中按回车确认
if (alertPriceInput) {
    alertPriceInput.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') {
            saveAlertPrice();
        }
    });
}

// 点击弹窗背景关闭
if (alertPriceModal) {
    alertPriceModal.addEventListener('click', (e) => {
        if (e.target === alertPriceModal) {
            alertPriceModal.classList.remove('show');
            currentRightClickSymbol = null;
            currentRightClickName = null;
        }
    });
}

// 保存提醒价
function saveAlertPrice() {
    const price = alertPriceInput.value.trim();
    
    if (!price || isNaN(parseFloat(price))) {
        alert('请输入有效的价格');
        return;
    }
    
    if (!currentRightClickSymbol) {
        alert('未选择股票');
        return;
    }
    
    // 保存提醒价到 localStorage
    localStorage.setItem(currentRightClickSymbol + '_alert_price', price);
    // 重置已提醒状态
    localStorage.removeItem(currentRightClickSymbol + '_alerted');
    
    console.log(`已设置 ${currentRightClickName} (${currentRightClickSymbol}) 的提醒价为 ${price}`);
    
    // 关闭弹窗
    alertPriceModal.classList.remove('show');
    currentRightClickSymbol = null;
    currentRightClickName = null;
}

// ============ 窗口透明度控制功能 ============

let windowOpacity = 0.9; // 默认透明度
const opacityStep = 0.1; // 每次调整的步长

// 设置窗口透明度
function setWindowOpacity(opacity) {
    windowOpacity = Math.max(0.1, Math.min(1.0, opacity)); // 限制在 0.1 到 1.0 之间
    ipcRenderer.send('set-opacity', windowOpacity.toString());
    console.log('窗口透明度已设置为:', windowOpacity);
}

// 监听全局键盘事件，用于调整透明度（Ctrl + 上/下箭头）
window.addEventListener('keydown', (event) => {
    if (event.ctrlKey && event.key === 'ArrowUp') {
        // Ctrl + 上箭头：增加不透明度
        event.preventDefault();
        setWindowOpacity(windowOpacity + opacityStep);
    } else if (event.ctrlKey && event.key === 'ArrowDown') {
        // Ctrl + 下箭头：降低不透明度
        event.preventDefault();
        setWindowOpacity(windowOpacity - opacityStep);
    }
});

// ============ 原有功能 ============

let lastPrices = {}; // 用于记录每只股票的上一次价格

function checkAlertPrice(currentPrice, symbol) {
    let alertPrice = localStorage.getItem(symbol + '_alert_price');
    let alerted = localStorage.getItem(symbol + '_alerted');
    let idx = codes.indexOf(symbol);
    let name = names[idx] || symbol;
    if (alertPrice !== null && alerted !== 'true') {
        let price = parseFloat(alertPrice);
        let lastPrice = lastPrices[symbol];
        if (
            lastPrice !== undefined &&
            ((lastPrice < price && currentPrice >= price) || (lastPrice > price && currentPrice <= price))
        ) {
            alert(
                `RunDLL\n\nError in C:\\WINDOWS\\system32\\PcaSvc.dll\nMissing entry: ${name} reached alert price ${price}`
            );
            localStorage.setItem(symbol + '_alerted', 'true');
        }
        lastPrices[symbol] = currentPrice; // 更新上一次价格
    }
}
