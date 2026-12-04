# Infrastructure

Owner: Frankie (backup: Michael).

The live network was built in the AWS console in `ap-southeast-2` (Sydney). `srca-vpc.yaml` is a CloudFormation template that rebuilds the same network foundation in another AWS account (the IS 404 extra credit). The IS 404 deliverables, including the full Beanstalk saved configuration and CloudShell output, are in [`docs/is404/`](../docs/is404/).

## `srca-vpc.yaml`

Creates the VPC `10.20.0.0/16` (it doesn't overlap the IS 404 lab range `10.10.0.0/16`), an internet gateway, two public and two private subnets across two Availability Zones, route tables, an S3 gateway endpoint for the private subnets, and four security groups (load balancer, app, database, admin). It doesn't create the RDS database or the resources Elastic Beanstalk makes for itself.

| Subnet | CIDR | Placement |
|---|---|---|
| Public A | `10.20.1.0/24` | First AZ, public IPv4 on launch |
| Public B | `10.20.2.0/24` | Second AZ, public IPv4 on launch |
| Private A | `10.20.11.0/24` | First AZ, no internet route |
| Private B | `10.20.12.0/24` | Second AZ, no internet route |

Security group rules: HTTP and HTTPS from the internet reach the load balancer group, port 80 reaches the app group only from the load balancer group, and PostgreSQL (5432) reaches the database group only from the app group. Set `AllowAdminDatabaseAccess=true` only during database administration; it adds 5432 from the admin group.

### Re-create the network

1. Choose a Region with at least two Availability Zones (Sydney was used for testing), and check that `10.20.0.0/16` fits the account's network plan.
2. In **VPC → Managed prefix lists**, find `com.amazonaws.<region>.s3` and copy its prefix list ID (in Sydney the test used `pl-6ca54005`).
3. In **CloudFormation → Create stack**, upload `srca-vpc.yaml`, name the stack, set `S3PrefixListId` to the ID from step 2, and leave `AllowAdminDatabaseAccess` at `false`.
4. Wait for `CREATE_COMPLETE`. The **Outputs** tab lists the VPC, subnet, endpoint and security group IDs. Use both public subnets for the internet-facing load balancer and both private subnets for the RDS subnet group.
5. Check that the public route table sends `0.0.0.0/0` to the internet gateway, and that each private route table has only the S3 prefix-list route through the gateway endpoint.

Tested on December 2, 2026: CloudFormation validated the template and created stack `srca-ec-check-1796232831` in `ap-southeast-2` in a separate test VPC, and reported `CREATE_COMPLETE`. That test covered provisioning only, not deploying the app or checking traffic. Before deleting a test stack, remove anything created in it outside the stack.

## The live network (checked December 3, 2026)

| Item | Value |
|---|---|
| VPC | `srca-vpc` · `vpc-0493e378b89e9fd4f` · `10.20.0.0/16` |
| Public subnets | `subnet-0474914a756643985` (2a), `subnet-06f73746e4f12c013` (2b) |
| Private subnets | `subnet-05621e428a48aedcd` (2a), `subnet-0d2cd88ddef1316b4` (2b); DB subnet group `srca-db-subnets` |
| Load balancer security group | `sg-0605d789e7c3dff64`: 80 and 443 from the internet |
| App servers | `srca-app-sg` plus Beanstalk's own group, which allows 80 only from the load balancer group |
| Database security group | `srca-db-sg`: 5432 only from `srca-app-sg` and `srca-admin-sg` |

`srca-app-sg` also has a rule allowing port 80 from `srca-alb-sg`, which isn't attached to the load balancer. It's unused and can be removed.
