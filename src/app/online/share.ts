import QRCode from 'qrcode';

/**
 * 房主分享给浏览器玩家的地址。
 *
 * 浏览器只打开房主 APK 提供的网页，随后在网页里输入房间号加入；
 * 因此链接里只有主机与端口，房间号仍由玩家手动确认，避免「点链接即入座」。
 */
export const buildShareUrl = (hostUrl: string): string => {
  const trimmed = hostUrl.trim().replace(/\/+$/, '');
  return trimmed ? `${trimmed}/` : '';
};

/** 把分享链接渲染成 data URL，供 `<img>` 直接显示；不联网、不依赖第三方服务。 */
export const renderShareQrCode = async (url: string): Promise<string | null> => {
  if (!url) return null;
  try {
    return await QRCode.toDataURL(url, {
      errorCorrectionLevel: 'M',
      margin: 4,
      width: 240,
      color: { dark: '#0f172a', light: '#ffffff' }
    });
  } catch {
    // 二维码只是分享的便捷入口，生成失败时仍可复制链接或手输地址。
    return null;
  }
};

/** 复制文本到剪贴板，返回是否成功。 */
export const copyText = async (text: string): Promise<boolean> => {
  if (!text) return false;
  if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
      // 非安全上下文（例如局域网 http）可能没有 clipboard 权限，走下面的兜底。
    }
  }
  if (typeof document === 'undefined') return false;
  try {
    const textarea = document.createElement('textarea');
    textarea.value = text;
    textarea.setAttribute('readonly', 'true');
    textarea.style.position = 'fixed';
    textarea.style.top = '-1000px';
    textarea.style.opacity = '0';
    document.body.appendChild(textarea);
    textarea.select();
    const copied = document.execCommand('copy');
    document.body.removeChild(textarea);
    return copied;
  } catch {
    return false;
  }
};
