INSERT INTO dbo.orders (order_id, customer_id, status_code, order_date, total_amount, updated_at) VALUES
  (2001, 1, N'PAID', '2026-01-25', 127401.50, '2026-01-25T10:00:00');
GO

INSERT INTO dbo.order_items (order_id, line_no, product_name, quantity, unit_price) VALUES
  (2001, 1, N'ノートPC',  1, 120000.00),
  (2001, 2, N'マウス',    2,   2500.00),
  (2001, 3, N'ケーブル',  3,    800.50);
GO
