import QRCode from 'qrcode';

/**
 * 分享链接的渲染与剪贴板。
 *
 * 链接本身由 `invite.ts` 生成（房主地址 + 房间号）；这里只负责把它变成二维码，
 * 以及把文本复制到剪贴板。两者都是 IO，不含房间号语义。
 */

/** 把链接渲染成 data URL，供 `<img>` 直接显示；不联网、不依赖第三方服务。 */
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
