# IS 404 deliverables

Owner: Frankie (backup: Michael). Captured from the live AWS account on December 3, 2026.

| File | What it is |
|---|---|
| [`SRC-Team-4-06-IS404-Infrastructure-Handoff.pdf`](SRC-Team-4-06-IS404-Infrastructure-Handoff.pdf) | The submitted PDF: URL, saved configuration, CloudShell output, RDS screenshot, merged PR, handoff documentation and the CloudFormation template |
| [`srca-final-current-d35165d.cfg.yml`](srca-final-current-d35165d.cfg.yml) | Full Beanstalk saved configuration for `Srca-prod` (secrets appear only as Secrets Manager ARNs) |
| [`subnets.txt`](subnets.txt) · [`vpc.json`](vpc.json) | Output of the `describe-subnets` and `describe-vpcs` commands from the assignment |
| [`architecture-diagram.png`](architecture-diagram.png) | Architecture diagram in the AWS icon style |
| [`rds-databases.jpg`](rds-databases.jpg) | Aurora and RDS → Databases page |

The CloudFormation template and how to use it are in [`infra/`](../../infra/). Day-to-day steps (deploys, restores, password changes) are in the [runbook](../runbook.md).
