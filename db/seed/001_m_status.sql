-- 全ケース共通のマスタデータ

INSERT INTO dbo.m_status (status_code, status_name, sort_order) VALUES
  (N'PENDING',   N'未払い',     1),
  (N'PAID',      N'支払済み',   2),
  (N'SHIPPED',   N'出荷済み',   3),
  (N'CANCELLED', N'キャンセル', 9);
GO
