-- DATOS SINTÉTICOS DE PRUEBA (ninguno copiado de producción)
BEGIN;
INSERT INTO stores(id,name,active) VALUES
 ('00000000-0000-4000-8000-0000000000a1','TEST Alberdi',true),
 ('00000000-0000-4000-8000-0000000000a2','TEST San Martín',true),
 ('00000000-0000-4000-8000-0000000000a3','TEST Tacuarí (cerrada)',false);
INSERT INTO registers(id,store_id,name,active) VALUES
 ('00000000-0000-4000-8000-0000000000b1','00000000-0000-4000-8000-0000000000a1','Caja 1',true),
 ('00000000-0000-4000-8000-0000000000b2','00000000-0000-4000-8000-0000000000a1','Caja 2',true),
 ('00000000-0000-4000-8000-0000000000b3','00000000-0000-4000-8000-0000000000a2','Caja 1',true);
SELECT create_employee_with_pin('TEST Cajero Alberdi','T201','739215','cashier','00000000-0000-4000-8000-0000000000a1','00000000-0000-4000-8000-0000000000b1');
SELECT create_employee_with_pin('TEST Cajero Alberdi 2','T202','618404','cashier','00000000-0000-4000-8000-0000000000a1','00000000-0000-4000-8000-0000000000b2');
SELECT create_employee_with_pin('TEST Cajero San Martín','T301','527793','cashier','00000000-0000-4000-8000-0000000000a2','00000000-0000-4000-8000-0000000000b3');
SELECT create_employee_with_pin('TEST Supervisor','T900','904417','supervisor',NULL,NULL);
INSERT INTO suppliers(id,name,active) VALUES ('00000000-0000-4000-8000-0000000000c1','TEST Proveedor',true);
INSERT INTO products(id,sku,name,price,cost_net,vat_rate,markup_rate,is_weighted,plu,supplier_id,active) VALUES
 ('00000000-0000-4000-8000-000000000101','7790000000011','TEST Gaseosa 1.5L',2500,1500,0,0.4,false,NULL,'00000000-0000-4000-8000-0000000000c1',true),
 ('00000000-0000-4000-8000-000000000102','7790000000028','TEST Galletitas 300g',1800,1000,0,0.5,false,NULL,'00000000-0000-4000-8000-0000000000c1',true),
 ('00000000-0000-4000-8000-000000000103','7790000000035','TEST Producto sin precio',0,0,0,0,false,NULL,NULL,true),
 ('00000000-0000-4000-8000-000000000104','2000101','TEST Jamón cocido (kg)',12000,8000,0,0.3,true,'101',NULL,true),
 ('00000000-0000-4000-8000-000000000105','7790000000042','TEST Producto inactivo',999,500,0,0.3,false,NULL,NULL,false),
 ('00000000-0000-4000-8000-000000000106','000000004166','TEST SKU con ceros (activo)',3000,2000,0,0.3,false,NULL,NULL,true),
 ('00000000-0000-4000-8000-000000000107','4166','TEST SKU sin ceros (inactivo)',3000,2000,0,0.3,false,NULL,NULL,false),
 ('00000000-0000-4000-8000-000000000108','7790000000059','TEST Yerba 1kg (2x1)',4000,2500,0,0.4,false,NULL,NULL,true);
INSERT INTO product_stocks(product_id,store_id,stock)
 SELECT p.id, s.id, 50 FROM products p CROSS JOIN stores s WHERE s.active;
INSERT INTO stock_movements(product_id,store_id,qty,delta,reason)
 SELECT product_id,store_id,stock,stock,'initial_load_100' FROM product_stocks;
INSERT INTO product_offers(product_id,store_id,type,value,qty_buy,qty_pay,starts_at,ends_at,is_active) VALUES
 ('00000000-0000-4000-8000-000000000108',NULL,'nxm',0,2,1,now()-interval '1 day',now()+interval '30 days',true);
-- Catálogo SEPA de prueba (EAN ficticios; incluye el caso Yogurísimo 162 g)
INSERT INTO product_catalog(ean,nombre,marca,cantidad,unidad,fuente,fecha_fuente) VALUES
 ('7799999000017','Yogur griego con cereal','Yogurísimo','162','gr','SEPA','2026-10-01'),
 ('7799999000024','Leche entera','TEST Marca','1','lt','SEPA','2026-10-01'),
 ('0007799999003','Producto EAN con ceros','TEST Marca','500','gr','SEPA','2026-10-01');
COMMIT;
