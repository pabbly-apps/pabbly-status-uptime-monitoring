import multer from 'multer';
import path from 'path';
import { fileURLToPath } from 'url';
import fs from 'fs';

// Raster only. An SVG is a document that can carry script, and uploads are served
// from the same origin as the admin app, so SVG is not accepted for new logos.
const EXTENSION_FOR_TYPE = {
  'image/png': '.png',
  'image/jpeg': '.jpg',
  'image/jpg': '.jpg',
};

// A path this module could have produced. .svg stays valid here so that a logo
// uploaded before SVG was dropped keeps working when settings are saved.
export const isLogoPath = (value) =>
  typeof value === 'string' && /^\/uploads\/logo-\d+\.(png|jpe?g|svg)$/i.test(value);

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

// Ensure uploads directory exists
const uploadsDir = path.join(__dirname, '../../uploads');
if (!fs.existsSync(uploadsDir)) {
  fs.mkdirSync(uploadsDir, { recursive: true });
}

// Configure storage
const storage = multer.diskStorage({
  destination: (req, file, cb) => {
    cb(null, uploadsDir);
  },
  filename: (req, file, cb) => {
    // Generate unique filename: logo-timestamp.ext
    const uniqueSuffix = Date.now();
    // From the checked type, never the client's filename: a .html name would
    // otherwise be served back as a page.
    const ext = EXTENSION_FOR_TYPE[file.mimetype];
    cb(null, `logo-${uniqueSuffix}${ext}`);
  },
});

// File filter - only allow images
const fileFilter = (req, file, cb) => {
  if (Object.hasOwn(EXTENSION_FOR_TYPE, file.mimetype)) {
    cb(null, true);
  } else {
    const error = new Error('Invalid file type. Only PNG, JPG and JPEG files are allowed.');
    error.status = 400;
    cb(error, false);
  }
};

// Configure multer
const upload = multer({
  storage: storage,
  fileFilter: fileFilter,
  limits: {
    fileSize: 2 * 1024 * 1024, // 2MB max file size
  },
});

export default upload;
