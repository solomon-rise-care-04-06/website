# SR&C donor site

This folder contains the public donor website that runs on Elastic Beanstalk.

Run these commands from the repository root to preview changes locally:

```sh
cd donor-site
npm ci
npm run dev
```

Open [the local preview](http://localhost:3000/home). The map needs a configured
database to display locations. Local edits are reviewed in a GitHub pull request.
To release a reviewed version, upload a ZIP of the contents of this folder to
the existing `Srca-prod` environment. Keep `package.json` at the root of the
ZIP and leave out `node_modules` and local environment files.

## Public impact data

Run the preview with `npm install` and `npm start`. For local development, put
`DATABASE_URL` in `.env`. On Elastic Beanstalk the connection can use the
existing `RDS_HOSTNAME`, `RDS_PORT`, `RDS_DB_NAME`, `RDS_USERNAME`, and
`RDS_PASSWORD` settings. For RDS TLS, set `RDS_CA_FILE` to the AWS RDS CA
bundle and omit URL SSL options that would override it. A private database
must be reached from the VPC or an existing secure tunnel.

Page requests use read-only access. The donor site reads employment figures
from `v_public_results` and totals approved project field entries on the
Education and Basic Needs pages. The existing reported figures are kept
where the schema does not store that exact measure, including completed
water, sanitation, and hygiene stations.

The map reads published projects and businesses from their existing tables.
Public projects and businesses with coordinates get their own pins on page
refresh. Businesses with a saved province can also appear on the map. Public
records without a mapped location remain in the location list.
