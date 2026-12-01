import { readFile, stat } from "node:fs/promises";
import { join, normalize } from "node:path";
import express from "express";
import { createSrcSet } from "img-optimizer";
import { createOptimizer, createPrivateOptimizer } from "img-optimizer/server";

const app = express();

app.get("/", (req, res) => {
  res.send(`
    <html>
        <style>
            body{
                margin: 0;
            }
        </style>
        <head>
            <title>Img Optimizer</title>
        </head>
        <body>
            <img srcset="${createSrcSet("/test-8k.jpg")}" />
            <img srcset="${createSrcSet(
              "https://pbs.twimg.com/media/ELSHvYBUUAAH4j1.jpg:large"
            )}" />
            <img src="/photos/5/image?size=640" />
        </body>
    </html>
    `);
});

const optimize = createOptimizer({
  domains: ["pbs.twimg.com"],
  // Local images come from the public folder only. Without this they are fetched
  // from this server, private routes included.
  loadStaticAsset: (src) => readFile(join("public", normalize("/" + src))),
});
app.use(express.static("public"));
app.get("/img-optimizer", async (req, res, next) => {
  const result = await optimize({
    url: req.url,
    headers: req.headers,
  });
  const { body, status, headers } = result;
  res.status(status).header(headers).send(body);
});

// A private image: the route decides who may see it, and `load` reads it from storage.
const photos = new Map([["5", "photos/5.jpg"]]);
const loadPhoto = async (id, etag) => {
  const file = photos.get(id);
  if (!file) {
    return null;
  }
  // The file's modification time changes whenever the photo does.
  const current = String((await stat(file)).mtimeMs);
  return etag === current
    ? { etag }
    : { etag: current, data: await readFile(file) };
};
const requirePhotoAccess = (req, res, next) => {
  // Check here that the user may see the photo, and answer 403 otherwise.
  next();
};
const optimizePhoto = createPrivateOptimizer();
app.get("/photos/:id/image", requirePhotoAccess, async (req, res, next) => {
  try {
    const { body, status, headers } = await optimizePhoto({
      url: req.originalUrl,
      headers: req.headers,
      load: (src, etag) => loadPhoto(req.params.id, etag),
    });
    res.status(status).header(headers).send(body);
  } catch (error) {
    next(error);
  }
});

app.listen(3000, () => {
  console.log("Listening on http://localhost:3000");
});
