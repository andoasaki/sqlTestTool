-- テーブル定義（固定）
-- ファイル名順に適用されます。GO はクライアント側の区切りとして扱われます。

SET ANSI_NULLS ON;
SET QUOTED_IDENTIFIER ON;
GO

-- 依存関係の逆順に削除（--no-reset で再適用する場合に備える）
IF OBJECT_ID(N'dbo.order_items', N'U') IS NOT NULL DROP TABLE dbo.order_items;
IF OBJECT_ID(N'dbo.orders', N'U') IS NOT NULL DROP TABLE dbo.orders;
IF OBJECT_ID(N'dbo.m_customer', N'U') IS NOT NULL DROP TABLE dbo.m_customer;
IF OBJECT_ID(N'dbo.m_status', N'U') IS NOT NULL DROP TABLE dbo.m_status;
GO

CREATE TABLE dbo.m_status (
  status_code NVARCHAR(20) NOT NULL,
  status_name NVARCHAR(50) NOT NULL,
  sort_order  INT          NOT NULL,
  CONSTRAINT PK_m_status PRIMARY KEY (status_code)
);
GO

CREATE TABLE dbo.m_customer (
  customer_id   INT           NOT NULL,
  customer_name NVARCHAR(100) NOT NULL,
  prefecture    NVARCHAR(20)  NOT NULL,
  is_active     BIT           NOT NULL CONSTRAINT DF_m_customer_is_active DEFAULT (1),
  created_at    DATETIME2(0)  NOT NULL,
  CONSTRAINT PK_m_customer PRIMARY KEY (customer_id)
);
GO

CREATE TABLE dbo.orders (
  order_id     INT           NOT NULL,
  customer_id  INT           NOT NULL,
  status_code  NVARCHAR(20)  NOT NULL,
  order_date   DATE          NOT NULL,
  total_amount DECIMAL(12,2) NOT NULL,
  updated_at   DATETIME2(0)  NOT NULL,
  CONSTRAINT PK_orders PRIMARY KEY (order_id),
  CONSTRAINT FK_orders_customer FOREIGN KEY (customer_id) REFERENCES dbo.m_customer (customer_id),
  CONSTRAINT FK_orders_status FOREIGN KEY (status_code) REFERENCES dbo.m_status (status_code)
);
GO

CREATE TABLE dbo.order_items (
  order_id     INT           NOT NULL,
  line_no      INT           NOT NULL,
  product_name NVARCHAR(100) NOT NULL,
  quantity     INT           NOT NULL,
  unit_price   DECIMAL(12,2) NOT NULL,
  CONSTRAINT PK_order_items PRIMARY KEY (order_id, line_no),
  CONSTRAINT FK_order_items_order FOREIGN KEY (order_id) REFERENCES dbo.orders (order_id)
);
GO
