SELECT o.order_id,
       o.order_date,
       o.total_amount
FROM dbo.orders AS o
WHERE o.order_date >= @from
ORDER BY o.order_date, o.order_id;
