import { IsBoolean } from 'class-validator';

/** Body for PUT /projects/:id/already-built. Must be sent as true or false. */
export class SetAlreadyBuiltDto {
  @IsBoolean()
  alreadyBuilt!: boolean;
}
