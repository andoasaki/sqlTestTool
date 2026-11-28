-- 注文が 1 件もないステータスも残す（SUM が NULL になる）
SELECT s.status_code,
       s.status_name,
       COUNT(o.order_id)  AS order_count,
       SUM(o.total_amount) AS total_amount
FROM dbo.m_status AS s
LEFT JOIN dbo.orders AS o
  ON o.status_code = s.status_code
GROUP BY s.status_code, s.status_name, s.sort_order
ORDER BY s.sort_order;
