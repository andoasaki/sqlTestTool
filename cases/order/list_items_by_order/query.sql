SELECT i.line_no,
       i.product_name,
       i.quantity,
       i.unit_price,
       i.quantity * i.unit_price AS line_amount
FROM dbo.order_items AS i
WHERE i.order_id = @orderId
ORDER BY i.line_no;
