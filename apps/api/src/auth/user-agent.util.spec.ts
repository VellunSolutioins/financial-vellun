import { describeUserAgent } from './user-agent.util';

const UA = {
  chromeWindows:
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
  edgeWindows:
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36 Edg/131.0.0.0',
  safariIphone:
    'Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1',
  chromeIphone:
    'Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) CriOS/131.0.6778.73 Mobile/15E148 Safari/604.1',
  chromeAndroid:
    'Mozilla/5.0 (Linux; Android 14; SM-S918B) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36',
  samsungAndroid:
    'Mozilla/5.0 (Linux; Android 14; SM-S918B) AppleWebKit/537.36 (KHTML, like Gecko) SamsungBrowser/26.0 Chrome/122.0.0.0 Mobile Safari/537.36',
  safariMac:
    'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Safari/605.1.15',
  firefoxLinux: 'Mozilla/5.0 (X11; Ubuntu; Linux x86_64; rv:133.0) Gecko/20100101 Firefox/133.0',
};

describe('describeUserAgent', () => {
  it.each([
    ['chromeWindows', 'Chrome', 'Windows', false],
    ['edgeWindows', 'Edge', 'Windows', false],
    ['safariIphone', 'Safari', 'iPhone', true],
    ['chromeIphone', 'Chrome', 'iPhone', true],
    ['chromeAndroid', 'Chrome', 'Android', true],
    ['samsungAndroid', 'Samsung Internet', 'Android', true],
    ['safariMac', 'Safari', 'macOS', false],
    ['firefoxLinux', 'Firefox', 'Linux', false],
  ] as const)('%s → %s no %s', (key, browser, os, mobile) => {
    expect(describeUserAgent(UA[key])).toEqual({ browser, os, mobile });
  });

  it('sem User-Agent, ou desconhecido, não inventa', () => {
    expect(describeUserAgent(null)).toEqual({ browser: null, os: null, mobile: false });
    expect(describeUserAgent('curl/8.4.0')).toEqual({ browser: null, os: null, mobile: false });
  });
});
