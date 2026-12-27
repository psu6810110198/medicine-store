import {
    IsArray,
    IsNotEmpty,
    IsInt,
    IsString,
    ValidateNested,
    Min,
} from 'class-validator';
import { Type } from 'class-transformer';

class AddItemDto {
    @IsString()
    @IsNotEmpty()
    productId: string;

    @IsInt()
    @Min(1)
    quantity: number;
}

export class AddItemsToOrderDto {
    @IsArray()
    @ValidateNested({ each: true })
    @Type(() => AddItemDto)
    items: AddItemDto[];
}
