import {
  DataTypes,
  Model,
  type CreationOptional,
  type ForeignKey,
  type InferAttributes,
  type InferCreationAttributes,
  type NonAttribute,
  type Sequelize,
} from 'sequelize';
import type { FulfillmentProviderName, ImageView, LinkItem, ProductStatus } from '@iss/shared-types';

export class Collection extends Model<InferAttributes<Collection>, InferCreationAttributes<Collection>> {
  declare id: CreationOptional<string>;
  declare name: string;
  declare slug: string;
  declare description: string | null;
  declare artworkUrl: string | null;
  declare featuredImageUrl: string | null;
  declare displayOrder: CreationOptional<number>;
  declare isPublished: CreationOptional<boolean>;
  declare isFeatured: CreationOptional<boolean>;
  declare seoTitle: string | null;
  declare seoDescription: string | null;
  declare marketingLinks: CreationOptional<LinkItem[]>;
  declare createdAt: CreationOptional<Date>;
  declare updatedAt: CreationOptional<Date>;
  declare products?: NonAttribute<Product[]>;

  static initModel(sequelize: Sequelize) {
    Collection.init(
      {
        id: { type: DataTypes.UUID, defaultValue: DataTypes.UUIDV4, primaryKey: true },
        name: { type: DataTypes.STRING(200), allowNull: false },
        slug: { type: DataTypes.STRING(160), allowNull: false, unique: true },
        description: { type: DataTypes.TEXT, allowNull: true },
        artworkUrl: { type: DataTypes.TEXT, allowNull: true },
        featuredImageUrl: { type: DataTypes.TEXT, allowNull: true },
        displayOrder: { type: DataTypes.INTEGER, allowNull: false, defaultValue: 0 },
        isPublished: { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: false },
        isFeatured: { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: false },
        seoTitle: { type: DataTypes.STRING(200), allowNull: true },
        seoDescription: { type: DataTypes.STRING(400), allowNull: true },
        marketingLinks: { type: DataTypes.JSONB, allowNull: false, defaultValue: [] },
        createdAt: DataTypes.DATE,
        updatedAt: DataTypes.DATE,
      },
      { sequelize, tableName: 'collections', modelName: 'Collection' },
    );
  }
}

export class Product extends Model<InferAttributes<Product>, InferCreationAttributes<Product>> {
  declare id: CreationOptional<string>;
  declare collectionId: ForeignKey<Collection['id']> | null;
  declare name: string;
  declare shortName: string | null;
  declare slug: string;
  declare shortDescription: string | null;
  declare description: string | null;
  declare manufacturer: string | null;
  declare garmentModel: string | null;
  declare garmentType: string | null;
  declare material: string | null;
  declare fit: string | null;
  declare fabricWeight: string | null;
  declare careInstructions: CreationOptional<string[]>;
  declare features: CreationOptional<string[]>;
  declare status: CreationOptional<ProductStatus>;
  declare isFeatured: CreationOptional<boolean>;
  declare displayOrder: CreationOptional<number>;
  declare collectionDisplayOrder: CreationOptional<number>;
  declare seoTitle: string | null;
  declare seoDescription: string | null;
  declare currency: CreationOptional<string>;
  declare fulfillmentProvider: CreationOptional<FulfillmentProviderName>;
  declare printifyShopId: string | null;
  declare printifyProductId: string | null;
  declare printProviderId: number | null;
  declare blueprintId: number | null;
  declare externalTitle: string | null;
  declare externalUpdatedAt: Date | null;
  declare lastSyncedAt: Date | null;
  declare syncStatus: CreationOptional<'never' | 'ok' | 'error' | 'missing'>;
  declare syncError: string | null;
  declare publishedAt: Date | null;
  declare createdAt: CreationOptional<Date>;
  declare updatedAt: CreationOptional<Date>;
  declare collection?: NonAttribute<Collection | null>;
  declare variants?: NonAttribute<ProductVariant[]>;
  declare images?: NonAttribute<ProductImage[]>;

  static initModel(sequelize: Sequelize) {
    Product.init(
      {
        id: { type: DataTypes.UUID, defaultValue: DataTypes.UUIDV4, primaryKey: true },
        name: { type: DataTypes.STRING(200), allowNull: false },
        shortName: { type: DataTypes.STRING(120), allowNull: true },
        slug: { type: DataTypes.STRING(160), allowNull: false, unique: true },
        shortDescription: { type: DataTypes.TEXT, allowNull: true },
        description: { type: DataTypes.TEXT, allowNull: true },
        manufacturer: { type: DataTypes.STRING(120), allowNull: true },
        garmentModel: { type: DataTypes.STRING(120), allowNull: true },
        garmentType: { type: DataTypes.STRING(120), allowNull: true },
        material: { type: DataTypes.STRING(300), allowNull: true },
        fit: { type: DataTypes.STRING(200), allowNull: true },
        fabricWeight: { type: DataTypes.STRING(120), allowNull: true },
        careInstructions: { type: DataTypes.JSONB, allowNull: false, defaultValue: [] },
        features: { type: DataTypes.JSONB, allowNull: false, defaultValue: [] },
        status: { type: DataTypes.STRING(20), allowNull: false, defaultValue: 'draft' },
        isFeatured: { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: false },
        displayOrder: { type: DataTypes.INTEGER, allowNull: false, defaultValue: 0 },
        collectionDisplayOrder: { type: DataTypes.INTEGER, allowNull: false, defaultValue: 0 },
        seoTitle: { type: DataTypes.STRING(200), allowNull: true },
        seoDescription: { type: DataTypes.STRING(400), allowNull: true },
        currency: { type: DataTypes.STRING(3), allowNull: false, defaultValue: 'USD' },
        fulfillmentProvider: { type: DataTypes.STRING(20), allowNull: false, defaultValue: 'mock' },
        printifyShopId: { type: DataTypes.STRING(40), allowNull: true },
        printifyProductId: { type: DataTypes.STRING(64), allowNull: true },
        printProviderId: { type: DataTypes.INTEGER, allowNull: true },
        blueprintId: { type: DataTypes.INTEGER, allowNull: true },
        externalTitle: { type: DataTypes.STRING(500), allowNull: true },
        externalUpdatedAt: { type: DataTypes.DATE, allowNull: true },
        lastSyncedAt: { type: DataTypes.DATE, allowNull: true },
        syncStatus: { type: DataTypes.STRING(20), allowNull: false, defaultValue: 'never' },
        syncError: { type: DataTypes.TEXT, allowNull: true },
        publishedAt: { type: DataTypes.DATE, allowNull: true },
        createdAt: DataTypes.DATE,
        updatedAt: DataTypes.DATE,
      },
      { sequelize, tableName: 'products', modelName: 'Product' },
    );
  }
}

export class ProductVariant extends Model<InferAttributes<ProductVariant>, InferCreationAttributes<ProductVariant>> {
  declare id: CreationOptional<string>;
  declare productId: ForeignKey<Product['id']>;
  declare source: CreationOptional<FulfillmentProviderName>;
  declare colorName: string;
  declare colorHex: string | null;
  declare size: string;
  declare sizeRank: CreationOptional<number>;
  declare sku: string | null;
  declare priceCents: number;
  declare currency: CreationOptional<string>;
  declare estimatedCostCents: number | null;
  declare printifyShopId: string | null;
  declare externalProductId: string | null;
  declare externalVariantId: string | null;
  declare printProviderId: number | null;
  declare isEnabled: CreationOptional<boolean>;
  declare isAvailable: CreationOptional<boolean>;
  declare isActive: CreationOptional<boolean>;
  declare needsPriceReview: CreationOptional<boolean>;
  declare weightGrams: number | null;
  declare removedAt: Date | null;
  declare lastSyncedAt: Date | null;
  declare createdAt: CreationOptional<Date>;
  declare updatedAt: CreationOptional<Date>;
  declare product?: NonAttribute<Product>;

  /** A variant can be bought only if the provider enables it, has it in stock, and the owner has it active. */
  get isPurchasable(): NonAttribute<boolean> {
    return this.isEnabled && this.isAvailable && this.isActive && !this.removedAt && this.priceCents > 0;
  }

  static initModel(sequelize: Sequelize) {
    ProductVariant.init(
      {
        id: { type: DataTypes.UUID, defaultValue: DataTypes.UUIDV4, primaryKey: true },
        source: { type: DataTypes.STRING(20), allowNull: false, defaultValue: 'mock' },
        colorName: { type: DataTypes.STRING(100), allowNull: false },
        colorHex: { type: DataTypes.STRING(7), allowNull: true },
        size: { type: DataTypes.STRING(20), allowNull: false },
        sizeRank: { type: DataTypes.INTEGER, allowNull: false, defaultValue: 0 },
        sku: { type: DataTypes.STRING(120), allowNull: true },
        priceCents: { type: DataTypes.INTEGER, allowNull: false },
        currency: { type: DataTypes.STRING(3), allowNull: false, defaultValue: 'USD' },
        estimatedCostCents: { type: DataTypes.INTEGER, allowNull: true },
        printifyShopId: { type: DataTypes.STRING(40), allowNull: true },
        externalProductId: { type: DataTypes.STRING(64), allowNull: true },
        externalVariantId: { type: DataTypes.STRING(64), allowNull: true },
        printProviderId: { type: DataTypes.INTEGER, allowNull: true },
        isEnabled: { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: true },
        isAvailable: { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: true },
        isActive: { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: true },
        needsPriceReview: { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: false },
        weightGrams: { type: DataTypes.INTEGER, allowNull: true },
        removedAt: { type: DataTypes.DATE, allowNull: true },
        lastSyncedAt: { type: DataTypes.DATE, allowNull: true },
        createdAt: DataTypes.DATE,
        updatedAt: DataTypes.DATE,
      },
      { sequelize, tableName: 'product_variants', modelName: 'ProductVariant' },
    );
  }
}

export class ProductImage extends Model<InferAttributes<ProductImage>, InferCreationAttributes<ProductImage>> {
  declare id: CreationOptional<string>;
  declare productId: ForeignKey<Product['id']>;
  declare source: CreationOptional<'printify' | 'local' | 'mock'>;
  declare src: string;
  declare alt: string | null;
  declare view: CreationOptional<ImageView>;
  declare colorName: string | null;
  declare externalVariantIds: CreationOptional<string[]>;
  declare externalKey: string | null;
  declare isDefault: CreationOptional<boolean>;
  declare isHidden: CreationOptional<boolean>;
  declare displayOrder: CreationOptional<number>;
  declare createdAt: CreationOptional<Date>;
  declare updatedAt: CreationOptional<Date>;

  static initModel(sequelize: Sequelize) {
    ProductImage.init(
      {
        id: { type: DataTypes.UUID, defaultValue: DataTypes.UUIDV4, primaryKey: true },
        source: { type: DataTypes.STRING(20), allowNull: false, defaultValue: 'local' },
        src: { type: DataTypes.TEXT, allowNull: false },
        alt: { type: DataTypes.STRING(300), allowNull: true },
        view: { type: DataTypes.STRING(10), allowNull: false, defaultValue: 'front' },
        colorName: { type: DataTypes.STRING(100), allowNull: true },
        externalVariantIds: { type: DataTypes.JSONB, allowNull: false, defaultValue: [] },
        externalKey: { type: DataTypes.STRING(128), allowNull: true },
        isDefault: { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: false },
        isHidden: { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: false },
        displayOrder: { type: DataTypes.INTEGER, allowNull: false, defaultValue: 0 },
        createdAt: DataTypes.DATE,
        updatedAt: DataTypes.DATE,
      },
      { sequelize, tableName: 'product_images', modelName: 'ProductImage' },
    );
  }
}
