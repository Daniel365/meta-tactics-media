import { ArrayMaxSize, IsArray, IsBoolean, IsIn, IsOptional, IsString, Matches, MaxLength, ValidateNested } from 'class-validator';
import { Type } from 'class-transformer';
import { SKILL_SURFACES } from '../skill.entity';

export class InstallSkillDto {
  @IsIn(['github'])
  source!: 'github';

  @IsString()
  @Matches(/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/, {
    message: 'repo 必须是 owner/repo 格式（仅字母、数字、_ . -）',
  })
  repo!: string;

  @IsOptional()
  @IsString()
  ref?: string;

  @IsOptional()
  @IsString()
  subdir?: string;
}

/** 真实联网安装：从 raw.githubusercontent.com 拉 SKILL.md */
export class InstallGithubDto {
  @IsString()
  @Matches(/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/, {
    message: 'repo 必须是 owner/repo 格式（仅字母、数字、_ . -）',
  })
  repo!: string;

  @IsOptional()
  @IsString()
  @MaxLength(120)
  ref?: string;

  @IsOptional()
  @IsString()
  @MaxLength(240)
  subdir?: string;
}

export class EnableSkillDto {
  @IsBoolean()
  enabled!: boolean;
}

export class MountSkillDto {
  @IsIn(SKILL_SURFACES as unknown as string[])
  surface!: (typeof SKILL_SURFACES)[number];

  @IsBoolean()
  enabled!: boolean;
}

export class GithubSearchQueryDto {
  @IsOptional()
  @IsString()
  @MaxLength(120)
  q?: string;

  @IsOptional()
  @IsIn(['stars', 'updated'])
  sort?: 'stars' | 'updated';

  @IsOptional()
  @IsString()
  page?: string;
}

/** 导入预览的单个候选提交项：candidateId 来自 preview，action 决定落库方式 */
export class ImportCommitItemDto {
  @IsString()
  @MaxLength(80)
  candidateId!: string;

  @IsIn(['create', 'copy', 'overwrite', 'skip'])
  action!: 'create' | 'copy' | 'overwrite' | 'skip';

  @IsOptional()
  @IsBoolean()
  enable?: boolean;

  @IsOptional()
  @IsArray()
  @ArrayMaxSize(9)
  @IsIn(SKILL_SURFACES as unknown as string[], { each: true })
  mounts?: string[];
}

/** 导入提交（token 一次性）：token + 逐候选动作 */
export class CommitImportDto {
  @IsString()
  @MaxLength(120)
  token!: string;

  @IsArray()
  @ArrayMaxSize(20)
  @ValidateNested({ each: true })
  @Type(() => ImportCommitItemDto)
  items!: ImportCommitItemDto[];
}
