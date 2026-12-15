import cors from 'cors';
import rateLimit from 'express-rate-limit';
import { env } from '../config/env.js';

const allowedOrigins = new Set(env.CORS_ORIGINS);

export const corsMiddleware = cors({
    origin(origin, callback) {
        // Allow server-to-server requests without an Origin header.
        if (!origin || allowedOrigins.has(origin)) {
            callback(null, true);
            return;
        }

        callback(null, false);
    },
    methods: ['GET', 'POST', 'PATCH', 'DELETE', 'OPTIONS'],
    allowedHeaders: [
        'Content-Type',
        'Authorization',
        'X-Filename',
        'X-Document-Title',
        'X-Document-Description',
        'X-Source-System',
        'X-Source-ID',
    ],
    maxAge: 600,
});

export const generalRateLimit = rateLimit({
    windowMs: 60 * 1000,
    limit: 120,
    standardHeaders: 'draft-8',
    legacyHeaders: false,
    message: {
        success: false,
        error: {
            code: 'RATE_LIMITED',
            message: 'Too many requests. Please try again later.',
        },
    },
});

export const documentRateLimit = rateLimit({
    windowMs: 15 * 60 * 1000,
    limit: 10,
    standardHeaders: 'draft-8',
    legacyHeaders: false,
    message: {
        success: false,
        error: {
            code: 'DOCUMENT_RATE_LIMITED',
            message: 'Too many document operations. Please try again later.',
        },
    },
});

export const aiRateLimit = rateLimit({
    windowMs: 60 * 1000,
    limit: 30,
    standardHeaders: 'draft-8',
    legacyHeaders: false,
    message: {
        success: false,
        error: {
            code: 'AI_RATE_LIMITED',
            message: 'Too many AI requests. Please try again later.',
        },
    },
});
