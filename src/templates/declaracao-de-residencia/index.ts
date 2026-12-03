import { defineTemplate } from '../../domain/templates';
import { fields } from './schema';
import { meta } from './meta';
import { render } from './render';

export const declaracaoDeResidencia = defineTemplate({ meta, fields, render });
