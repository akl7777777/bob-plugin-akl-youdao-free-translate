var config = require('./config.js');
var utils = require('./utils.js');
var CryptoJS = require("crypto-js");

// ==================== 有道网页版翻译接口(动态密钥 + AES 解密) ====================
// 有道已废弃固定的 sign key, 现在需要先请求 /webtranslate/key 换取 secretKey/aesKey/aesIv
const YD_CLIENT = 'fanyideskweb';
const YD_PRODUCT = 'webfanyi';
const YD_POINT_PARAM = 'client,mysticTime,product';
const YD_KEYID = 'webfanyi-key-getter-2025';
// 换取 secretKey 用的签名密钥, 取自有道网页端 JS
const YD_KEY_GETTER_SECRET = 'yU5nT5dK3eZ1pI4j';
const YD_USER_AGENT = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36';
// 有道会校验 Cookie, 缺少时接口返回 code 50(网络验证失败)
const YD_COOKIE = 'OUTFOX_SEARCH_USER_ID=-198948307@211.83.126.235; OUTFOX_SEARCH_USER_ID_NCOO=976405377.6815147';

function md5Hex(value) {
    return CryptoJS.MD5(value.toString()).toString(CryptoJS.enc.Hex);
}

// key 为动态获取到的 secretKey
function signParams(key) {
    const mysticTime = (new Date()).getTime();
    return {
        sign: md5Hex('client=' + YD_CLIENT + '&mysticTime=' + mysticTime + '&product=' + YD_PRODUCT + '&key=' + key),
        client: YD_CLIENT,
        product: YD_PRODUCT,
        appVersion: '12.0.0',
        vendor: 'web',
        pointParam: YD_POINT_PARAM,
        mysticTime: mysticTime,
        keyfrom: 'fanyi.web',
        mid: 1,
        screen: 1,
        model: 1,
        network: 'wifi',
        abtest: 0,
        yduuid: 'abcdefg'
    };
}

function formEncode(params) {
    return Object.keys(params).map(function (key) {
        return encodeURIComponent(key) + '=' + encodeURIComponent(params[key]);
    }).join('&');
}

// Bob 会按 Content-Type 尝试把响应当作 JSON 解析, 加密后的密文会解析失败,
// 此时 response.data 可能为空, 所以优先取 rawData(原始二进制)再转字符串
function getResponseText(resp) {
    if (resp.rawData && typeof resp.rawData.toUTF8 === 'function') {
        const text = resp.rawData.toUTF8();
        if (text) {
            return text;
        }
    }
    if (typeof resp.data === 'string') {
        return resp.data;
    }
    if (resp.data && typeof resp.data.toUTF8 === 'function') {
        const text = resp.data.toUTF8();
        if (text) {
            return text;
        }
    }
    return '';
}

// 接口返回的是 URL-safe base64, CryptoJS 只支持标准 base64, 需要先做替换
function decodeTranslateData(raw, aesKey, aesIv) {
    if (!raw) {
        return null;
    }
    const base64 = String(raw).replace(/-/g, '+').replace(/_/g, '/');
    const key = CryptoJS.enc.Hex.parse(md5Hex(aesKey));
    const iv = CryptoJS.enc.Hex.parse(md5Hex(aesIv));
    const cfg = {
        iv: iv,
        mode: CryptoJS.mode.CBC,
        padding: CryptoJS.pad.Pkcs7
    };
    // 两种调用方式都试一次, 兼容不同版本 crypto-js 对入参的处理
    const inputs = [
        CryptoJS.lib.CipherParams.create({ciphertext: CryptoJS.enc.Base64.parse(base64)}),
        base64
    ];
    for (let i = 0; i < inputs.length; i += 1) {
        try {
            const decrypted = CryptoJS.AES.decrypt(inputs[i], key, cfg);
            if (decrypted && decrypted.sigBytes > 0) {
                const text = decrypted.toString(CryptoJS.enc.Utf8);
                if (text) {
                    return text;
                }
            }
        } catch (e) {
            $log.error('解密失败 ==> ' + e);
        }
    }
    return null;
}

const translateErrorMessages = {
    2: '翻译失败，请重试',
    10: '翻译内容过长',
    20: '翻译内容过长',
    30: '翻译引擎繁忙，请稍后重试',
    40: '暂不支持该语种',
    50: '网络验证失败，请稍后重试'
};

// 调用有道网页版翻译, 返回 { toParagraphs }
async function youdaoWebTranslate(text, from, to) {
    const keyResp = await $http.request({
        method: 'GET',
        url: 'https://dict.youdao.com/webtranslate/key?' + formEncode(Object.assign({keyid: YD_KEYID}, signParams(YD_KEY_GETTER_SECRET))),
        header: {
            'User-Agent': YD_USER_AGENT,
            'Cookie': YD_COOKIE,
            'Referer': 'https://fanyi.youdao.com/'
        }
    });
    if (keyResp.error) {
        const err = new Error();
        Object.assign(err, {
            _type: 'network',
            _message: '获取翻译密钥失败 - ' + (keyResp.error.localizedDescription || JSON.stringify(keyResp.error)),
        });
        throw err;
    }
    if (!keyResp.data || keyResp.data.code !== 0 || !keyResp.data.data) {
        const err = new Error();
        Object.assign(err, {
            _type: 'api',
            _message: '获取翻译密钥失败 - ' + JSON.stringify(keyResp.data),
        });
        throw err;
    }
    const keyInfo = keyResp.data.data;
    const body = Object.assign({
        i: text,
        from: from,
        to: to,
        useTerm: 'false',
        dictResult: 'true',
        keyid: 'webfanyi',
        noCheckPrivate: 'false'
    }, signParams(keyInfo.secretKey));

    const resp = await $http.request({
        method: 'POST',
        url: 'https://dict.youdao.com/webtranslate',
        header: {
            // Bob 只识别标准的 Content-Type, 会据此把 body 对象编码成 a=b&c=d
            'Content-Type': 'application/x-www-form-urlencoded',
            'User-Agent': YD_USER_AGENT,
            'Cookie': YD_COOKIE,
            'Referer': 'https://fanyi.youdao.com/'
        },
        body: body
    });
    if (resp.error) {
        const err = new Error();
        Object.assign(err, {
            _type: 'network',
            _message: '接口请求错误 - ' + (resp.error.localizedDescription || JSON.stringify(resp.error)),
        });
        throw err;
    }
    const rawText = getResponseText(resp);
    $log.info('有道翻译响应内容长度 ==> ' + rawText.length);
    const decoded = decodeTranslateData(rawText, keyInfo.aesKey, keyInfo.aesIv);
    if (!decoded) {
        // 接口异常时可能直接返回明文 JSON, 这里解析出来给出更明确的错误
        let plain = null;
        try {
            plain = JSON.parse(rawText);
        } catch (e) {
            plain = null;
        }
        const err = new Error();
        Object.assign(err, {
            _type: 'api',
            _message: plain && plain.code !== undefined
                ? (translateErrorMessages[plain.code] || plain.msg || ('翻译失败 - ' + rawText.slice(0, 100)))
                : ('翻译结果解密失败(内容长度=' + rawText.length + ', 开头=' + rawText.slice(0, 40) + ')'),
        });
        throw err;
    }
    let json;
    try {
        json = JSON.parse(decoded);
    } catch (e) {
        const err = new Error();
        Object.assign(err, {
            _type: 'api',
            _message: '翻译结果解析失败 - ' + decoded.slice(0, 100),
        });
        throw err;
    }
    if (json.code !== 0) {
        const err = new Error();
        Object.assign(err, {
            _type: 'api',
            _message: translateErrorMessages[json.code] || json.msg || ('翻译失败 - ' + JSON.stringify(json)),
        });
        throw err;
    }
    const toParagraphs = (json.translateResult || []).map(function (paragraph) {
        return paragraph.map(function (item) {
            return item.tgt;
        }).join('').replace(/[\r\n]+$/, '');
    });
    if (!toParagraphs.length) {
        const err = new Error();
        Object.assign(err, {
            _type: 'api',
            _message: '接口未返回翻译结果',
        });
        throw err;
    }
    return {toParagraphs: toParagraphs};
}

function supportLanguages() {
    return config.supportedLanguages.map(([standardLang]) => standardLang);
}

function translate(query, completion) {
    (async () => {
        const targetLanguage = utils.langMap.get(query.detectTo);
        const sourceLanguage = utils.langMap.get(query.detectFrom);
        if (!targetLanguage) {
            const err = new Error();
            Object.assign(err, {
                _type: 'unsupportLanguage',
                _message: '不支持该语种',
            });
            throw err;
        }
        const source_lang = sourceLanguage || 'zh-CHS';
        const target_lang = targetLanguage || 'en';
        const translate_text = query.text || '';

        const dictionaryUrl = 'https://dict.youdao.com/jsonapi_s?doctype=json&jsonversion=4'

        if (translate_text !== '') {
            // 优化英文单词判定正则表达式
            if (/^[a-zA-Z,\.\?!'\s]+$/.test(translate_text)
                && translate_text.split(/\s+/).filter(word => /^[a-zA-Z\s]+$/.test(word)).length === 1) {
                // 只做英文单词,正则排除
                let y = ["option_avatar", "nickname"]
                    , w = "Mk6hqtUp33DGGtoS63tTJbMUYjRrG1Lu"
                    , v = "webdict"
                    , _ = "web"
                const h = function (t) {
                    return CryptoJS.MD5(t.toString()).toString(CryptoJS.enc.Hex);
                }
                let time = "".concat(translate_text).concat(v).length % 10,
                    r = "".concat(translate_text).concat(v),
                    o = h(r),
                    n = "".concat(_).concat(translate_text).concat(time + '').concat(w).concat(o),
                    f = h(n)

                // 查字典,不查句子
                const body = Object.assign({}, {
                    "q": translate_text,
                    "keyfrom": "webdict",
                    "sign": f,
                    "client": "web",
                    "t": time
                });
                $http.request({
                    method: "POST",
                    url: dictionaryUrl,
                    header: {
                        "content-type": "application/x-www-form-urlencoded",
                        "user-agent": "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/110.0.0.0 Safari/537.36"
                    },
                    body: body,
                    handler: function (resp) {
                        if (resp.error) {
                            completion({
                                error: {
                                    type: resp.error.code || 'unknown',
                                    message: resp.error.localizedDescription || '未知错误',
                                    addtion: resp.error.localizedDescription,
                                },
                            });
                        }
                        const toDict = {
                            word: translate_text,
                            phonetics: [],
                            parts: [],
                            exchanges: [],
                            additions: []
                        }
                        if (resp.data.ec && resp.data.ec.word && resp.data.ec.word.trs && resp.data.ec.word.trs.length) {
                            const word = resp.data.ec.word
                            if (word.usphone) {
                                toDict.phonetics.push({
                                    "type": "us",
                                    "value": word.usphone,
                                    "tts": {
                                        "type": "url",
                                        "value": "https://dict.youdao.com/dictvoice?audio=" + word.usspeech + "&type=2"
                                    }
                                })
                            }
                            if (word.ukphone) {
                                toDict.phonetics.push({
                                    "type": "uk",
                                    "value": word.ukphone,
                                    "tts": {
                                        "type": "url",
                                        "value": "https://dict.youdao.com/dictvoice?audio=" + word.ukspeech + "&type=1"
                                    }
                                })
                            }
                            word.trs.forEach(function (e) {
                                toDict.parts.push({part: e.pos, means: [e.tran]})
                            })
                            if (word.wfs && word.wfs.length) {
                                word.wfs.forEach(function (e) {
                                    toDict.exchanges.push({name: e.wf.name, words: [e.wf.value]})
                                })
                            }
                            if (word.prototype) {
                                toDict.exchanges.push({name: '原形', words: [word.prototype]})
                            }
                            toDict.additions.push({
                                name: '标签',
                                value: (resp.data.ec.exam_type ? resp.data.ec.exam_type.join('/') : '')
                            })
                            completion({
                                result: {
                                    from: query.detectFrom,
                                    to: query.detectTo,
                                    fromParagraphs: translate_text.split('\n'),
                                    toParagraphs: resp.data.ec.web_trans,
                                    toDict: toDict,
                                },
                            });
                        } else if (resp.data.typos && resp.data.typos.typo && resp.data.typos.typo.length) {
                            // 优化未查询到单词时的模糊匹配
                            resp.data.typos.typo.forEach(function (e) {
                                toDict.exchanges.push({name: '您要找的是不是:' + e.trans, words: [e.word]})
                            })
                            // toDict.phonetics.push({
                            //     "type": "us",
                            //     "value": "未找到"
                            // })
                            toDict.parts.push({part: '抱歉,', means: ['未找到“' + translate_text + '”相关的词']})
                            completion({
                                result: {
                                    from: query.detectFrom,
                                    to: query.detectTo,
                                    fromParagraphs: translate_text.split('\n'),
                                    toParagraphs: ('抱歉没有找到“' + translate_text + '”相关的词').split('\n'),
                                    toDict: toDict,
                                },
                            });
                        } else {
                            $log.error('*********** 词典查询err ==> ' + JSON.stringify(resp.data))
                            completion({
                                error: {
                                    type: 'unknown',
                                    message: JSON.stringify(resp.data) || '未知错误',
                                    addtion: '未知错误',
                                },
                            });
                        }
                    }
                });
            } else {
                const serverUrl = $option.serverUrl;
                const type = $option.type;
                let url = serverUrl || 'http://127.0.0.1:9527/youdaoTranslate';
                if (type === 'local') {
                    // 本地版直接调用有道网页版接口: 先获取动态密钥, 再翻译并解密
                    const from = sourceLanguage && sourceLanguage !== 'Auto' ? sourceLanguage : 'auto'
                    const to = targetLanguage === 'Auto' ? 'auto' : targetLanguage
                    const result = await youdaoWebTranslate(query.text, from, to)
                    const toParagraphs = []
                    result.toParagraphs.forEach(function (e) {
                        // 如果目标是中文,则需要将英文标点替换为中文标点
                        if (target_lang === 'zh-CHS') {
                            e = utils.replacePunctuation(e)
                        }
                        toParagraphs.push(e)
                    })
                    completion({
                        result: {
                            from: query.detectFrom,
                            to: query.detectTo,
                            toParagraphs: toParagraphs,
                        },
                    });
                } else {
                    try {
                        const body = Object.assign({}, {
                            "text": translate_text,
                            "source_lang": source_lang,
                            "target_lang": target_lang
                        });
                        $http.request({
                            method: "POST",
                            url: url,
                            header: {
                                "Content-Type": "application/json"
                            },
                            body: body,
                            handler: function (resp) {
                                if (resp.error) {
                                    completion({
                                        error: {
                                            type: resp.error.code || 'unknown',
                                            message: resp.error.localizedDescription || '未知错误',
                                            addtion: resp.error.localizedDescription,
                                        },
                                    });
                                }
                                const rs = []
                                if (resp.data.translateResult && resp.data.translateResult.length) {
                                    for (let i = 0; i < resp.data.translateResult.length; i++) {
                                        if (resp.data.translateResult[i].length) {
                                            let rsParagraph = ''
                                            for (let j = 0; j < resp.data.translateResult[i].length; j++) {
                                                rsParagraph += resp.data.translateResult[i][j].tgt
                                            }
                                            // 如果目标是中文,则需要将英文标点替换为中文标点
                                            if (target_lang === 'zh-CHS') {
                                                rsParagraph = utils.replacePunctuation(rsParagraph)
                                            }
                                            rs.push(rsParagraph)
                                        }
                                    }
                                }
                                completion({
                                    result: {
                                        from: query.detectFrom,
                                        to: query.detectTo,
                                        toParagraphs: rs,
                                    },
                                });
                            }
                        });
                    } catch (e) {
                        $log.error('接口请求错误 ==> ' + JSON.stringify(e))
                        Object.assign(e, {
                            _type: 'network',
                            _message: '接口请求错误 - ' + JSON.stringify(e),
                        });
                        throw e;
                    }
                }
            }

        }
    })().catch((err) => {
        $log.error('***********解析返回值异常==>' + JSON.stringify(err))
        completion({
            error: {
                type: err._type || 'unknown',
                message: err._message || '未知错误',
                addtion: err._addtion,
            },
        });
    });
}

exports.supportLanguages = supportLanguages;
exports.translate = translate;
