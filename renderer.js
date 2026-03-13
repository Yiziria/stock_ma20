// 导入 electron 的 ipcRenderer 模块
const { ipcRenderer } = require('electron')

// 从 localStorage 中获取'codes'和'names'的数据
let codes = getStorageData('codes')
let names = getStorageData('names')

console.log('启动时加载的数据:', {codes, names}); // 调试信息

// 初始化界面边界
initBounds();

// 如果 codes 和 names 数组都非空，则获取股票数据
if(codes.length > 0 && names.length > 0){
    console.log('启动时获取股票数据:', codes.join(',')); // 调试信息
    getStockData(true, codes.join(','));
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
    let tdCurrent = tr.querySelector(`td#${symbol}current`);
    let tdPercent = tr.querySelector(`td#${symbol}percent`);
    let tdMA5 = tr.querySelector(`td#${symbol}ma5`);
    let tdMA10 = tr.querySelector(`td#${symbol}ma10`);
    let tdMA20 = tr.querySelector(`td#${symbol}ma20`);

    // 确保股票数据存在
    if (stock) {
        // 更新单元格内容，若数据不存在则显示'N/A'
        tdCurrent.innerHTML = stock['current'] !== undefined ? stock['current'] : 'N/A';
        tdPercent.innerHTML = stock['percent'] !== undefined ? stock['percent'] + '%' : 'N/A';
        
        // 检查当前股价是否触达均线并添加提醒
        checkForAlerts(stock['current'], stock['ma5'], stock['ma10'], stock['ma20'], symbol);
        // 检查提醒价
        checkAlertPrice(stock['current'], symbol);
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

// 每 3 秒获取股票数据（如果需要）
setInterval(() => {
    if (isMarketOpen() && codes.length > 0) {
        getStockData(false, codes.join(',')); // 获取股票数据
    }
}, 3000);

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

// 监听输入框的键盘事件
input.addEventListener('keydown', (e) => {
    if (e.key == "Enter") {
        let value = e.target.value;
        console.log('输入框值:', value); // 调试信息
        let keys = value.split(' ');
        if (keys[0] == 'add' && keys.length > 2) {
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
            sortTableByHeldStatus();
        } else if (keys[0] == 'remove' && keys.length > 1) {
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
            }
        } else if (keys[0] == 'clear') {
            names = [];
            codes = [];
            let table = document.getElementById('table');
            let length = table.childNodes.length;
            for (let i = 2; i < length; i++) {
                table.removeChild(table.childNodes[2]);
            }
            // 清除所有提醒价和已提醒标记
            Object.keys(localStorage).forEach(key => {
                if (key.endsWith('_alert_price') || key.endsWith('_alerted')) {
                    localStorage.removeItem(key);
                }
            });
            getStockData(false, codes.join(','));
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
    let heldRows = rows.filter(row => row.classList.contains('held-stock'));
    let nonHeldRows = rows.filter(row => !row.classList.contains('held-stock'));

    // 清空表格
    while (table.rows.length > 1) {
        table.deleteRow(1);
    }

    // 先添加高亮行，再添加非高亮行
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
    tdSymbol.innerHTML = stockName;
    tdSymbol.className = 'tdStart';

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