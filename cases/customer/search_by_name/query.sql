SELECT c.customer_id,
       c.customer_name,
       c.prefecture
FROM dbo.m_customer AS c
WHERE c.customer_name LIKE N'%' + @keyword + N'%'
ORDER BY c.customer_id;
