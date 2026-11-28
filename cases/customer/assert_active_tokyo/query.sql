SELECT c.customer_id,
       c.customer_name
FROM dbo.m_customer AS c
WHERE c.is_active = 1
  AND c.prefecture = N'東京都'
ORDER BY c.customer_id;
