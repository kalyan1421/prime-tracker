# ---------- Public website (PrimeDevelopers-web) ----------
#
# The marketing site, moving here from Firebase Hosting so the tracker and the website
# share one account and one bill. Same shape as the tracker's own SPA in cloudfront.tf:
# a private bucket reached only through CloudFront OAC, with client-side routes falling
# back to index.html.
#
# Two stages, two switches:
#   enable_website = true   bucket + CloudFront on its own *.cloudfront.net address.
#                           Nothing about theprimedeveloper.com changes — that is the
#                           preview the client reviews while the 2023 site stays live.
#   + enable_dns   = true   adds the apex and www aliases on the wildcard cert and the
#                           Route 53 records, which takes the old site down. The
#                           domain's zone is NOT in this account today (checked 23 Oct
#                           2026); enable_dns creates a new one, and nothing changes for
#                           visitors until the registrar's nameservers point at it.
#   + website_certificate_arn   the path actually taken (18 Dec 2026): the domain and its
#                           zone stay in the other AWS account (349691992153). An ACM
#                           cert requested by hand in this account, validated by a CNAME
#                           added in that zone, puts apex and www on the distribution;
#                           the apex/www alias records are then edited by hand in that
#                           zone. No zone is created here, so enable_dns stays false.
#
# Cache-Control is set per object at upload (see the website repo's
# docs/tracker-sync-and-aws-plan.md), mirroring firebase.json: HTML revalidates every
# navigation with a 10-minute edge copy; hashed assets, draco and fonts are immutable.
#
# The website's API and database are not here: the API moves to the existing EC2 host
# behind nginx, and its database becomes `prime_website` on the existing RDS instance.

variable "enable_website" {
  description = <<-EOT
    Create the public website's bucket and CloudFront distribution on its own
    *.cloudfront.net address. Does not touch theprimedeveloper.com unless enable_dns
    is also true — see the header of website.tf.
  EOT
  type        = bool
  default     = false
}

variable "website_certificate_arn" {
  description = <<-EOT
    ACM certificate (us-east-1) for the apex and *.domain, made outside Terraform because
    the domain's DNS zone lives in another AWS account. When set, the website's
    distribution answers on the apex and www without enable_dns. Empty = not on the domain
    (unless enable_dns, which uses the cert in acm.tf instead).
  EOT
  type        = string
  default     = ""
}

locals {
  website_bucket_name = "${var.project}-website-${local.account_id}"
  # Only with a certificate for the domain can the distribution answer on it: the one
  # acm.tf makes with enable_dns, or one made by hand (website_certificate_arn).
  website_on_domain = var.enable_website && (var.enable_dns || var.website_certificate_arn != "")
  website_cert_arn  = var.enable_dns ? one(aws_acm_certificate_validation.main[*].certificate_arn) : var.website_certificate_arn
  # AWS-managed SecurityHeadersPolicy: HSTS, nosniff, frame-options, referrer-policy.
  cf_security_headers = "67f7725c-6f97-4210-82d7-5512b31e9d03"
  # AWS-managed CachingDisabled and AllViewerExceptHostHeader, for the API.
  cf_caching_disabled       = "4135ea2d-6df8-44a3-9df3-4b5a84be39ad"
  cf_all_viewer_except_host = "b689b0a8-53d0-40ab-baf2-68738e2966ac"
  # The website API runs on the tracker's EC2 host as a second process; nginx there
  # answers on the nip.io name it holds a certificate for, and maps /website-api/ to
  # that process. Same-origin from the browser's side: no CORS on AWS at all.
  website_api_origin = trimprefix(local.nip_io_app_origin, "https://")
}

# Resized images (/api/img/...) differ only by width and quality, and their paths are
# never reused, so they are cached on exactly those two parameters for up to a year.
resource "aws_cloudfront_cache_policy" "website_images" {
  count       = var.enable_website ? 1 : 0
  name        = "${local.name}-website-images"
  min_ttl     = 1
  default_ttl = 86400
  max_ttl     = 31536000
  parameters_in_cache_key_and_forwarded_to_origin {
    cookies_config {
      cookie_behavior = "none"
    }
    headers_config {
      header_behavior = "none"
    }
    query_strings_config {
      query_string_behavior = "whitelist"
      query_strings {
        items = ["width", "quality"]
      }
    }
  }
}

# The website's public data: properties, site content and news. The API already marks
# these answers `s-maxage=60, stale-while-revalidate=300` (PrimeDevelopers-web
# common/decorators/cacheable.decorator.ts), but /api/* had caching switched off, so every
# visitor waited for the server. This policy keeps what the API's own header allows and
# nothing else: with no Cache-Control the default is 0, so an answer nobody marked as
# public is never stored. An editor's change shows within about a minute.
#
# Origin is part of the key because the API's CORS answer differs per origin. Cookies and
# query strings are not: these routes read neither.
resource "aws_cloudfront_cache_policy" "website_public_api" {
  count       = var.enable_website ? 1 : 0
  name        = "${local.name}-website-public-api"
  min_ttl     = 0
  default_ttl = 0
  max_ttl     = 86400
  parameters_in_cache_key_and_forwarded_to_origin {
    enable_accept_encoding_gzip   = true
    enable_accept_encoding_brotli = true
    cookies_config {
      cookie_behavior = "none"
    }
    headers_config {
      header_behavior = "whitelist"
      headers {
        items = ["Origin"]
      }
    }
    query_strings_config {
      query_string_behavior = "none"
    }
  }
}

resource "aws_s3_bucket" "website" {
  count  = var.enable_website ? 1 : 0
  bucket = local.website_bucket_name
}

resource "aws_s3_bucket_public_access_block" "website" {
  count                   = var.enable_website ? 1 : 0
  bucket                  = aws_s3_bucket.website[0].id
  block_public_acls       = true
  block_public_policy     = true
  ignore_public_acls      = true
  restrict_public_buckets = true
}

resource "aws_s3_bucket_server_side_encryption_configuration" "website" {
  count  = var.enable_website ? 1 : 0
  bucket = aws_s3_bucket.website[0].id
  rule {
    apply_server_side_encryption_by_default {
      sse_algorithm = "AES256"
    }
  }
}

# The bucket holds uploads under media/ beside the deployed site, and the site deploy
# syncs with --delete. Versioning means a wrong delete or overwrite of a photograph can
# be undone; the lifecycle keeps that from growing for ever. Build output is replaced
# on every deploy, so its old versions are dropped quickly.
resource "aws_s3_bucket_versioning" "website" {
  count  = var.enable_website ? 1 : 0
  bucket = aws_s3_bucket.website[0].id
  versioning_configuration {
    status = "Enabled"
  }
}

resource "aws_s3_bucket_lifecycle_configuration" "website" {
  count      = var.enable_website ? 1 : 0
  bucket     = aws_s3_bucket.website[0].id
  depends_on = [aws_s3_bucket_versioning.website]

  rule {
    id     = "media-old-versions"
    status = "Enabled"
    filter {
      prefix = "media/"
    }
    noncurrent_version_expiration {
      noncurrent_days = 90
    }
  }

  rule {
    id     = "site-old-versions"
    status = "Enabled"
    filter {
      prefix = "assets/"
    }
    noncurrent_version_expiration {
      noncurrent_days = 7
    }
  }

  rule {
    id     = "expired-delete-markers"
    status = "Enabled"
    filter {}
    expiration {
      expired_object_delete_marker = true
    }
    abort_incomplete_multipart_upload {
      days_after_initiation = 2
    }
  }
}

# Sent by CloudFront on every request to the website API, and required by nginx
# (PrimeDevelopers-web scripts/aws/02-deploy-api.sh), so the API answers CloudFront
# and nothing else. Created by that repo's scripts/aws/01-database.sh; read here so
# the value lives in one place. It does land in state — keep the state in the S3
# backend (versions.tf), which is encrypted and private.
data "aws_ssm_parameter" "website_origin_secret" {
  count           = var.enable_website ? 1 : 0
  name            = "/${var.project}/website/ORIGIN_SECRET"
  with_decryption = true
}

# Paths that have a prerendered page of their own (PrimeDevelopers-web's
# scripts/prerender.mjs writes /about/index.html, /properties/<slug>/index.html, …
# so share previews show that page's title and image). The web deploy keeps this
# store in step with the files it uploads: one key per path, value unused. Shipped
# empty, which leaves routing exactly as before.
resource "aws_cloudfront_key_value_store" "website_routes" {
  count   = var.enable_website ? 1 : 0
  name    = "${local.name}-website-routes"
  comment = "Prerendered website paths (managed by PrimeDevelopers-web deploy)"
}

# The SPA fallback firebase.json's "**" -> /index.html rewrite provided: a request for
# an app route (no file extension) gets the app shell; a file keeps its own path and,
# if missing, its real 403/404. Only the site's default behaviour runs this — /api/*
# never does, so API status codes reach the browser unchanged.
#
# An app route listed in website_routes gets its own prerendered file instead of the
# shell. Anything else — a property published after the last deploy, a typo, a store
# lookup that fails — still gets /index.html, so no route can break because of the
# store. S3 is never asked for a file the store does not name: with OAC and no
# ListBucket, a missing key would be a 403, not a fallback.
# /api/img/* -> the pre-made variant in S3, or a redirect to a canonical size. The
# code and its tests are in functions/ (node --test infra/terraform/functions/website-img.test.mjs).
resource "aws_cloudfront_function" "website_img" {
  count   = var.enable_website ? 1 : 0
  name    = "${local.name}-website-img"
  runtime = "cloudfront-js-2.0"
  comment = "Resized images to their stored variant, off-ladder sizes redirected"
  publish = true
  code    = file("${path.module}/functions/website-img.js")
}

resource "aws_cloudfront_function" "website_spa" {
  count                        = var.enable_website ? 1 : 0
  name                         = "${local.name}-website-spa"
  runtime                      = "cloudfront-js-2.0"
  comment                      = "www to the bare domain, app routes to their prerendered page or /index.html"
  publish                      = true
  key_value_store_associations = [aws_cloudfront_key_value_store.website_routes[0].arn]
  # The code and its tests are in functions/ (node --test infra/terraform/functions/website-spa.test.mjs).
  code = replace(
    file("${path.module}/functions/website-spa.js"),
    "__ROUTES_STORE_ID__",
    element(split("/", aws_cloudfront_key_value_store.website_routes[0].arn), 1),
  )
}

locals {
  # The two inline <script>s in PrimeDevelopers-web's apps/web/index.html, as built for
  # AWS: `node scripts/csp-hashes.mjs apps/web/dist/index.html` prints these. Editing
  # either script changes its hash; scripts/deploy-web-aws.sh refuses to upload a build whose
  # hashes are missing here.
  website_inline_script_hashes = [
    "'sha256-YIBcEM0kDZDJsxqS8urL+aPPdGpWyqWnfyYNYKO3kI8='", # content prefetch + hero preload (built for theprimedeveloper.com)
    "'sha256-MWOenPb/0DJ7K6cRoF3wv9jbY4E3DDKYpTbC86DJapI='", # the same, built for the CloudFront host (before 18 Dec 2026); drop once no build uses it
    "'sha256-uAzqyD1wWKUpp5mDstOH3HMDtTK+v/nBvnZ9EOL2fvo='", # theme before first paint
  ]

  # What the site loads, and from where:
  # - 'wasm-unsafe-eval' and blob: workers: the Draco and Meshopt decoders of the 3D
  #   floor plans compile WebAssembly, Draco inside a worker built from a blob.
  # - style 'unsafe-inline': React style attributes and the animation libraries.
  # - storage.googleapis.com: Centro Plaza's tenant images (src/data/centroPlazaInfo.js).
  # - cdn.jsdelivr.net: the HDR the 404 page's 3D scene lights itself with (drei preset).
  # - YouTube and Vimeo: video embeds in the CMS and the Learn pages.
  # - www.google.com/maps (frames): the map on /contact and each property's
  #   neighbourhood map. blob: (connect): three.js fetches the textures a .glb
  #   unpacks into blob URLs. Both found in the report-only review (16 Nov 2026,
  #   PrimeDevelopers-web docs/csp-rollout.md) — enforcing without them blanks
  #   the maps and the 3D viewers.
  # - www.instagram.com (frames): the About section's video can be an Instagram reel or
  #   post, embedded as https://www.instagram.com/<reel|p|tv>/<id>/embed/
  #   (PrimeDevelopers-web apps/web/src/lib/video.js). It answers 200 there, no redirect.
  # No analytics: Google Analytics / Firebase were removed from the site on 16 Nov 2026
  # (its privacy policy says it runs none), and their hosts with them.

  website_csp = join("; ", [
    "default-src 'self'",
    "script-src 'self' ${join(" ", local.website_inline_script_hashes)} 'wasm-unsafe-eval'",
    "worker-src 'self' blob:",
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data: blob: https://storage.googleapis.com",
    "font-src 'self' data:",
    "connect-src 'self' https://cdn.jsdelivr.net blob:",
    "media-src 'self' blob:",
    "frame-src https://www.youtube.com https://www.youtube-nocookie.com https://player.vimeo.com https://www.google.com/maps https://www.instagram.com",
    "object-src 'none'",
    "base-uri 'self'",
    "form-action 'self'",
    "frame-ancestors 'self'",
    "report-uri /api/csp-report",
  ])
}

# The site's own pages: the AWS-managed SecurityHeadersPolicy's headers, unchanged,
# plus an enforced Content-Security-Policy. It ran report-only first; the reports were
# reviewed in PrimeDevelopers-web's docs/csp-rollout.md before this was enforced.
# Violations are still posted to /api/csp-report and land as `[CSP]` lines in the
# website API's log group. Rollback (minutes): move local.website_csp back into a
# custom_headers_config item named Content-Security-Policy-Report-Only and apply.
# Only the default behaviour uses this — /api/* answers JSON, which a CSP does not
# govern.
resource "aws_cloudfront_response_headers_policy" "website_site" {
  count   = var.enable_website ? 1 : 0
  name    = "${local.name}-website-site"
  comment = "Security headers + enforced CSP for the website's pages"

  security_headers_config {
    strict_transport_security {
      access_control_max_age_sec = 31536000
      override                   = false
    }
    content_type_options {
      override = true
    }
    frame_options {
      frame_option = "SAMEORIGIN"
      override     = false
    }
    referrer_policy {
      referrer_policy = "strict-origin-when-cross-origin"
      override        = false
    }
    xss_protection {
      protection = true
      mode_block = true
      override   = false
    }
    # CloudFront refuses Content-Security-Policy as a custom header (400
    # InvalidArgument): an enforced policy has to be set here. Report-only has no
    # slot of its own, which is why it was a custom header before.
    content_security_policy {
      content_security_policy = local.website_csp
      override                = true
    }
  }
}

# Its own OAC rather than cloudfront.tf's: that one exists only with enable_dns, and
# the preview has to work before the domain does.
resource "aws_cloudfront_origin_access_control" "website" {
  count                             = var.enable_website ? 1 : 0
  name                              = "${local.name}-website-oac"
  origin_access_control_origin_type = "s3"
  signing_behavior                  = "always"
  signing_protocol                  = "sigv4"
}

resource "aws_cloudfront_distribution" "website" {
  count               = var.enable_website ? 1 : 0
  enabled             = true
  is_ipv6_enabled     = true
  default_root_object = "index.html"
  price_class         = "PriceClass_100"
  aliases             = local.website_on_domain ? [var.domain_name, "www.${var.domain_name}"] : []
  comment             = "${local.name} public website"

  origin {
    domain_name              = aws_s3_bucket.website[0].bucket_regional_domain_name
    origin_id                = "website-s3"
    origin_access_control_id = aws_cloudfront_origin_access_control.website[0].id

    # Origin Shield: every edge fetches through one regional cache in front of the
    # origin, so an object is fetched (or, for /api/img, resized) once for all of
    # them instead of once per edge. Most visitors are in Texas, spread over the
    # Dallas, Houston and other US edges; without this each of those edges paid a
    # cold resize on the t3.micro for every image (5-20 s per image under load,
    # measured 18 Dec 2026). us-east-1: the region the bucket and the host are in.
    origin_shield {
      enabled              = true
      origin_shield_region = "us-east-1"
    }
  }

  # /api/... -> https://<nip.io>/website-api/api/... -> nginx -> 127.0.0.1:3002.
  origin {
    domain_name = local.website_api_origin
    origin_id   = "website-api"
    origin_path = "/website-api"
    origin_shield {
      enabled              = true
      origin_shield_region = "us-east-1"
    }
    custom_header {
      name  = "X-Origin-Verify"
      value = data.aws_ssm_parameter.website_origin_secret[0].value
    }
    custom_origin_config {
      http_port              = 80
      https_port             = 443
      origin_protocol_policy = "https-only"
      origin_ssl_protocols   = ["TLSv1.2"]
      # A resize of a 2 MB original on a t3.micro, or a cold API, can take seconds.
      origin_read_timeout = 60
    }
  }

  # Resized images (Dec 2026). The website-img function points /api/img/... at
  # /v/<bucket>/<path>/w<W>-q<Q>.webp. The group reads that from the bucket's
  # media/ prefix first; a missing file is a 403 there (OAC, no ListBucket), and the
  # group then asks the resizer's fallback route, /api/img/v/..., which makes the
  # file, stores it in S3 for next time and serves it. Each size is rendered once,
  # ever, rather than once per edge on the t3.micro.
  origin {
    domain_name              = aws_s3_bucket.website[0].bucket_regional_domain_name
    origin_id                = "website-img-s3"
    origin_path              = "/media"
    origin_access_control_id = aws_cloudfront_origin_access_control.website[0].id
    origin_shield {
      enabled              = true
      origin_shield_region = "us-east-1"
    }
  }

  origin {
    domain_name = local.website_api_origin
    origin_id   = "website-img-api"
    origin_path = "/website-api/api/img"
    origin_shield {
      enabled              = true
      origin_shield_region = "us-east-1"
    }
    custom_header {
      name  = "X-Origin-Verify"
      value = data.aws_ssm_parameter.website_origin_secret[0].value
    }
    custom_origin_config {
      http_port              = 80
      https_port             = 443
      origin_protocol_policy = "https-only"
      origin_ssl_protocols   = ["TLSv1.2"]
      origin_read_timeout    = 60
    }
  }

  origin_group {
    origin_id = "website-img"
    failover_criteria {
      status_codes = [403, 404, 500, 502, 503, 504]
    }
    member {
      origin_id = "website-img-s3"
    }
    member {
      origin_id = "website-img-api"
    }
  }

  ordered_cache_behavior {
    path_pattern               = "/api/img/*"
    target_origin_id           = "website-img"
    viewer_protocol_policy     = "redirect-to-https"
    allowed_methods            = ["GET", "HEAD"]
    cached_methods             = ["GET", "HEAD"]
    cache_policy_id            = aws_cloudfront_cache_policy.website_images[0].id
    response_headers_policy_id = local.cf_security_headers
    compress                   = false # already WebP
    function_association {
      event_type   = "viewer-request"
      function_arn = aws_cloudfront_function.website_img[0].arn
    }
  }

  # The public reads, kept at the edge (see website_public_api). Read-only on purpose:
  # the one write that shares a prefix, PUT /api/content/<section>, does not match
  # "/api/content" and goes to the uncached behaviour below, as do /api/admin/*.
  dynamic "ordered_cache_behavior" {
    for_each = ["/api/properties", "/api/properties/*", "/api/content", "/api/news", "/api/news/*"]
    content {
      path_pattern               = ordered_cache_behavior.value
      target_origin_id           = "website-api"
      viewer_protocol_policy     = "redirect-to-https"
      allowed_methods            = ["GET", "HEAD", "OPTIONS"]
      cached_methods             = ["GET", "HEAD"]
      cache_policy_id            = aws_cloudfront_cache_policy.website_public_api[0].id
      response_headers_policy_id = local.cf_security_headers
      compress                   = true
    }
  }

  # Everything else under /api: never cached here (admin responses are per-user, and
  # the public ones carry their own short Cache-Control for browsers), every method,
  # every header but Host — nginx needs its own name for SNI and server_name.
  ordered_cache_behavior {
    path_pattern               = "/api/*"
    target_origin_id           = "website-api"
    viewer_protocol_policy     = "redirect-to-https"
    allowed_methods            = ["GET", "HEAD", "OPTIONS", "PUT", "POST", "PATCH", "DELETE"]
    cached_methods             = ["GET", "HEAD"]
    cache_policy_id            = local.cf_caching_disabled
    origin_request_policy_id   = local.cf_all_viewer_except_host
    response_headers_policy_id = local.cf_security_headers
    compress                   = true
  }

  # Client-side routing (/properties/centro-plaza) is a viewer-request rewrite on the
  # site's own behaviour only — see aws_cloudfront_function.website_spa. It used to be
  # distribution-wide custom_error_response 403/404 → /index.html 200, which also
  # rewrote every API 403 and 404 into a 200 HTML page: a missing property, a refused
  # origin, a tracker push to an unknown project all "succeeded".
  default_cache_behavior {
    target_origin_id           = "website-s3"
    viewer_protocol_policy     = "redirect-to-https"
    allowed_methods            = ["GET", "HEAD", "OPTIONS"]
    cached_methods             = ["GET", "HEAD"]
    cache_policy_id            = local.cf_caching_optimized
    response_headers_policy_id = aws_cloudfront_response_headers_policy.website_site[0].id
    compress                   = true
    function_association {
      event_type   = "viewer-request"
      function_arn = aws_cloudfront_function.website_spa[0].arn
    }
  }

  web_acl_id = aws_wafv2_web_acl.website[0].arn

  restrictions {
    geo_restriction {
      restriction_type = "none"
    }
  }

  # On the domain: the wildcard cert in acm.tf, which names the apex and *.domain and
  # so covers www. Before that: CloudFront's own certificate for *.cloudfront.net,
  # which AWS only offers with the TLSv1 floor.
  viewer_certificate {
    cloudfront_default_certificate = !local.website_on_domain
    acm_certificate_arn            = local.website_on_domain ? local.website_cert_arn : null
    ssl_support_method             = local.website_on_domain ? "sni-only" : null
    minimum_protocol_version       = local.website_on_domain ? "TLSv1.2_2021" : "TLSv1"
  }
}

data "aws_iam_policy_document" "website_bucket" {
  count = var.enable_website ? 1 : 0
  statement {
    actions   = ["s3:GetObject"]
    resources = ["${aws_s3_bucket.website[0].arn}/*"]
    principals {
      type        = "Service"
      identifiers = ["cloudfront.amazonaws.com"]
    }
    condition {
      test     = "StringEquals"
      variable = "AWS:SourceArn"
      values   = [aws_cloudfront_distribution.website[0].arn]
    }
  }
}

resource "aws_s3_bucket_policy" "website" {
  count  = var.enable_website ? 1 : 0
  bucket = aws_s3_bucket.website[0].id
  policy = data.aws_iam_policy_document.website_bucket[0].json
}

# Apex and www, IPv4 and IPv6 — the distribution has IPv6 on, and an A record alone
# would leave IPv6-only clients resolving nothing.
resource "aws_route53_record" "website" {
  # Only when the zone is in this account (enable_dns); otherwise these are hand-made.
  for_each = local.website_on_domain && var.enable_dns ? {
    apex_a    = { name = var.domain_name, type = "A" }
    apex_aaaa = { name = var.domain_name, type = "AAAA" }
    www_a     = { name = "www.${var.domain_name}", type = "A" }
    www_aaaa  = { name = "www.${var.domain_name}", type = "AAAA" }
  } : {}
  zone_id = aws_route53_zone.main[0].zone_id
  name    = each.value.name
  type    = each.value.type
  alias {
    name                   = aws_cloudfront_distribution.website[0].domain_name
    zone_id                = aws_cloudfront_distribution.website[0].hosted_zone_id
    evaluate_target_health = false
  }
}

output "website_bucket" {
  description = "S3 bucket for the public website build (null until enable_website=true)."
  value       = one(aws_s3_bucket.website[*].bucket)
}

output "website_cloudfront_distribution_id" {
  description = "For the website's deploy to invalidate after an upload."
  value       = one(aws_cloudfront_distribution.website[*].id)
}

output "website_cloudfront_domain" {
  description = "The preview address. Add https://<this> to the website API's CORS_ORIGINS."
  value       = one(aws_cloudfront_distribution.website[*].domain_name)
}
