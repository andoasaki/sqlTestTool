INSERT INTO dbo.orders (order_id, customer_id, status_code, order_date, total_amount, updated_at) VALUES
  (3001, 1, N'PAID',    '2025-12-20', 1000.00, '2025-12-20T10:00:00'),
  (3002, 2, N'PAID',    '2026-01-05', 2000.00, '2026-01-05T10:00:00'),
  (3003, 3, N'SHIPPED', '2026-01-06', 3000.00, '2026-01-06T10:00:00'),
  (3004, 5, N'PENDING', '2026-02-01', 4000.00, '2026-02-01T10:00:00');
GO
