import { Global, Module } from '@nestjs/common';
import { BarcodeProductsService } from './barcode-products.service';
import { ProductsController } from './products.controller';
import { ProductsService } from './products.service';

@Global()
@Module({
  controllers: [ProductsController],
  providers: [ProductsService, BarcodeProductsService],
  exports: [ProductsService, BarcodeProductsService],
})
export class ProductsModule {}
