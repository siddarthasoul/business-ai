import type { RequestHandler } from 'express';
import { ApiError } from '../utils/api-error.js';

export const notFoundHandler: RequestHandler = (req, _res, next) => {
    next(new ApiError(404, 'ROUTE_NOT_FOUND', 'Requested resource was not found'));
};