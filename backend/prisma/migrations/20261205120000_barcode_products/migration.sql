-- CreateTable
CREATE TABLE "BarcodeProduct" (
    "barcode" TEXT NOT NULL,
    "found" BOOLEAN NOT NULL,
    "name" TEXT,
    "brand" TEXT,
    "quantity" TEXT,
    "categories" TEXT[],
    "imageUrl" TEXT,
    "fetchedAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "BarcodeProduct_pkey" PRIMARY KEY ("barcode")
);
