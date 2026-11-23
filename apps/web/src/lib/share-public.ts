/**
 * §5.1 F6 (гостевой доступ): вьюшечные типы публичной ссылки.
 *
 * Отдельный модуль (не `@seo/db`): client-компоненты import-graph не должны
 * тянуть в браузер пакет БД. Структура совпадает с `SharePublicView` из
 * `@seo/db`, чтобы серверный `checkSharePassword` присваивался без приведения.
 */

export interface ShareTargetView {
  template: string;
  format: string;
  path: string | null;
  createdAt: Date;
}

export interface SharePublicKeyView {
  id: string;
  targetType: string;
  targetId: string;
  allowDownload: boolean;
  createdByEmail: string | null;
  createdAt: Date;
  expiresAt: Date | null;
  revokedAt: Date | null;
  viewCount: number;
  lastViewAt: Date | null;
}

export interface SharePublicView {
  key: SharePublicKeyView;
  target: ShareTargetView | null;
  passwordOk: boolean | null;
}
