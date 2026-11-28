-- 索引（固定）

CREATE INDEX IX_orders_customer_date ON dbo.orders (customer_id, order_date DESC, order_id DESC);
CREATE INDEX IX_orders_status ON dbo.orders (status_code);
GO
