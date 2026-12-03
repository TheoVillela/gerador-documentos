import { defineTemplate } from '../../domain/templates';
import { check, fields } from './schema';
import { meta } from './meta';
import { render } from './render';

export const contratoDeAluguel = defineTemplate({ meta, fields, check, render });
