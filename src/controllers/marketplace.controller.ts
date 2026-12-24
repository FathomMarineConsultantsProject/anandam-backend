import { Request, Response } from "express";
import { PrismaClient } from "@prisma/client";
import {
  bookablePractitionerWhere,
  publicPractitionerSelect,
  publicPractitionerWhere,
  toPublicPractitioner,
} from "../services/practitionerVisibility";

const prisma = new PrismaClient();


const textMatches = (query: string): any[] => {
  const contains = {
    contains: query,
    mode: "insensitive" as const,
  };

  return [
    { user: { fullName: contains } },
    { practitionerType: contains },
    { professionalTitle: contains },
    { shortBio: contains },
    { about: contains },
    { location: contains },
    { specialties: { some: { specialty: { name: contains } } } },
  ];
};


const uniqueSorted = (values: (string | null)[]): string[] =>
  Array.from(
    new Set(
      values
        .map((value) => (value || "").trim())
        .filter(Boolean)
    )
  ).sort((a, b) => a.localeCompare(b));


// ======================================================
// GET MARKETPLACE PRACTITIONERS
// ======================================================

export const getPractitioners = async (
  req: Request,
  res: Response
) => {
  try {
    const {
      search,
      keywords,
      location,
      type,
      specialty,
      language,
      minPrice,
      maxPrice,
      page = "1",
      limit = "12",
    } = req.query;

    const pageNumber =
      Math.max(Math.floor(Number(page)) || 1, 1);

    const pageSize =
      Math.min(
        Math.max(Math.floor(Number(limit)) || 12, 1),
        50
      );

    const where: any = {
      ...bookablePractitionerWhere,
    };

    if (type) {
      where.practitionerType =
        String(type);
    }

    if (language) {
      where.languages = {
        has: String(language),
      };
    }

    const locationQuery =
      String(location || "").trim().slice(0, 100);

    if (locationQuery) {
      where.location = {
        contains: locationQuery,
        mode: "insensitive",
      };
    }

    if (minPrice || maxPrice) {
      where.sessionPrice = {};

      if (minPrice) {
        where.sessionPrice.gte =
          Number(minPrice);
      }

      if (maxPrice) {
        where.sessionPrice.lte =
          Number(maxPrice);
      }
    }

    if (specialty) {
      where.specialties = {
        some: {
          specialty: {
            slug:
              String(specialty),
          },
        },
      };
    }

    // search AND (any keyword): separate entries in AND.
    const textFilters: any[] = [];

    const searchQuery =
      String(search || "").trim().slice(0, 100);

    if (searchQuery) {
      textFilters.push({
        OR: textMatches(searchQuery),
      });
    }

    const keywordList =
      String(keywords || "")
        .split(",")
        .map((item) => item.trim().slice(0, 40))
        .filter(Boolean)
        .slice(0, 20);

    if (keywordList.length) {
      textFilters.push({
        OR: keywordList.flatMap(textMatches),
      });
    }

    if (textFilters.length) {
      where.AND = textFilters;
    }

    const [
      practitioners,
      total,
      facetRows,
    ] = await Promise.all([
      prisma.practitionerProfile.findMany({
        where,

        skip:
          (pageNumber - 1) *
          pageSize,

        take: pageSize,

        orderBy: [
          { createdAt: "desc" },
          { id: "desc" },
        ],

        select: publicPractitionerSelect,
      }),

      prisma.practitionerProfile.count({
        where,
      }),

      prisma.practitionerProfile.findMany({
        where: bookablePractitionerWhere,

        select: {
          languages: true,
          location: true,
        },
      }),
    ]);

    return res.status(200).json({
      practitioners:
        practitioners.map(toPublicPractitioner),

      pagination: {
        page: pageNumber,
        limit: pageSize,
        total,
        totalPages:
          Math.ceil(
            total / pageSize
          ),
      },

      facets: {
        languages:
          uniqueSorted(
            facetRows.flatMap((row) => row.languages)
          ),
        locations:
          uniqueSorted(
            facetRows.map((row) => row.location)
          ),
      },
    });

  } catch (error) {
    console.error(
      "getPractitioners:",
      error
    );

    return res.status(500).json({
      message:
        "Unable to load practitioners",
    });
  }
};


// ======================================================
// GET PRACTITIONER PROFILE
// ======================================================

export const getPractitionerBySlug = async (
  req: Request,
  res: Response
) => {
  try {
    const slug = String(req.params.slug);

    const practitioner =
      await prisma.practitionerProfile.findFirst({
        where: {
          ...publicPractitionerWhere,
          isCreator: false,
          slug,
        },

        select: publicPractitionerSelect,
      });

    if (!practitioner) {
      return res.status(404).json({
        message:
          "Practitioner not found",
      });
    }

    return res.status(200).json({
      practitioner:
        toPublicPractitioner(practitioner),
    });

  } catch (error) {
    console.error(
      "getPractitionerBySlug:",
      error
    );

    return res.status(500).json({
      message:
        "Unable to load practitioner",
    });
  }
};


// ======================================================
// GET MARKETPLACE SPECIALTIES
// ======================================================

export const getSpecialties = async (
  req: Request,
  res: Response
) => {
  try {
    const specialties =
      await prisma.specialty.findMany({
        where: {
          isActive: true,
        },

        orderBy: {
          name: "asc",
        },

        select: {
          id: true,
          slug: true,
          name: true,
          description: true,
        },
      });

    return res.status(200).json({
      specialties,
    });

  } catch (error) {
    console.error(
      "getSpecialties:",
      error
    );

    return res.status(500).json({
      message:
        "Unable to load specialties",
    });
  }
};