-- 有効（is_active = 1）な顧客を都道府県で絞り込む
SELECT c.customer_id,
       c.customer_name,
       c.prefecture
FROM dbo.m_customer AS c
WHERE c.prefecture = @prefecture
  AND c.is_active = 1
ORDER BY c.customer_id;
